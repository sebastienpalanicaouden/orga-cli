#!/usr/bin/env node
// orga from a terminal, for a person or their agent. One file, without dependencies.
//
// A result goes to the standard output, with the exit code 0. A refusal or a failure goes to the
// standard error, with the exit code 1. Every sentence is in SAY.

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const SAY = {
  waiting: (code, page) => `Code : ${code}

Vérifiez que la page ouverte dans votre navigateur montre ce code, puis autorisez l'accès.
Si elle ne s'est pas ouverte, ouvrez cette adresse, sur cet appareil ou un autre :
${page}

En attente de votre autorisation. Le code est valable 10 minutes.
`,
  connected: ({ address, email }) => `Connecté à ${address} avec le compte ${email}.`,
  computer: ({ computer }) => `Ordinateur : ${computer}`,
  already: ({ address, email }) => `Cet ordinateur est déjà connecté à ${address} avec le compte ${email}.
Pour changer de compte ou d'adresse, lancez d'abord orga logout.`,
  refused: "Accès refusé. Cet ordinateur n'est pas connecté.",
  expired: "Ce code n'est plus valable. Relancez orga login.",
  noAddress: "Indiquez l'adresse d'orga : orga login <adresse>",
  refusedAddress:
    "Adresse refusée : elle doit commencer par https://, sauf sur localhost. Sinon, votre accès circulerait en clair.",
  notConnected: "Cet ordinateur n'est pas connecté à orga. Lancez orga login.",
  withdrawn: "L'accès de cet ordinateur a été retiré. Relancez orga login.",
  keychainRefused: "Le Trousseau a refusé l'accès : cet ordinateur n'est pas connecté.",
  keychainKept: "Le Trousseau n'a pas effacé l'accès de cet ordinateur.",
  down: "orga ne répond pas. Réessayez plus tard.",
  unknownCommand:
    "Commande inconnue. Les commandes d'orga : login, status, logout, init, task list, task load, task add.",
  cannotRead: (file, reason) => `Impossible de lire ${file} : ${reason}.`,
  cannotWrite: (file, reason) => `Impossible d'écrire ${file} : ${reason}.`,
  unexpected: (reason) => `Une erreur a arrêté la commande : ${reason}.`,
};

/** Ends the command: its sentence goes to the standard error, with the exit code 1. */
class Refusal extends Error {}

/** orga didn't answer, or not as orga does. A command with its own sentence for that catches it. */
class Down extends Refusal {
  constructor() {
    super(SAY.down);
  }
}

// ——— Commands ———

/** By name, of one or two words: what runs it, given its arguments, and how many it takes. */
const COMMANDS = {
  login: { run: login, most: 1 },
  status: { run: status, most: 0 },
};

async function login([given]) {
  const current = await currentAccess();
  if (current) throw new Refusal(SAY.already(current));

  const address = given ? originOf(given) : rememberedAddress();
  if (!address) throw new Refusal(SAY.noAddress);

  // Made here, and sent only as its digest until it is used: the answers of orga hold no secret.
  const secret = randomBytes(32).toString("hex");
  const { code } = await request(address, "POST", "/demande", {
    body: { computer: computerName(), digest: createHash("sha256").update(secret).digest("hex") },
  });
  if (!/^[A-Z]{4}-[A-Z]{4}$/.test(code)) throw new Down();
  rememberAddress(address);

  const page = `${address}/autoriser/${code}`;
  say(SAY.waiting(code, page));
  openInBrowser(page);
  const { email, computer } = await answerTo(address, secret);

  try {
    connect({ address, secret, email, computer });
  } catch (error) {
    // An access this computer can't keep must not stay open.
    await request(address, "DELETE", "/acces", { secret }).catch(() => {});
    throw error;
  }
  say(SAY.connected({ address, email }));
}

/**
 * Waits for the answer given in the browser, and returns it once it is an authorization. A failure
 * stops nothing: orga alone says when the code is over. Without it, the wait lasts the 10 minutes of
 * the code, and the one more during which orga still gives an answer.
 */
async function answerTo(address, secret) {
  const end = Date.now() + 11 * 60_000;
  for (;;) {
    await sleep(2_000);
    let answer;
    try {
      answer = await request(address, "GET", "/demande", { secret });
    } catch (error) {
      if (!(error instanceof Down)) throw error;
      if (Date.now() < end) continue;
      throw new Refusal(SAY.expired);
    }
    if (answer.state === "authorized") return answer;
    if (answer.state === "refused") throw new Refusal(SAY.refused);
    if (answer.state !== "pending") throw new Refusal(SAY.expired);
  }
}

/** The connection of this computer, as it remembers it when orga doesn't answer. */
async function status() {
  const current = await currentAccess().catch((error) => {
    if (error instanceof Down) return readConnection();
    throw error;
  });
  if (!current) throw new Refusal(SAY.notConnected);
  say(`${SAY.connected(current)}\n${SAY.computer(current)}`);
}

// ——— orga ———

/** What a failure waits for before each new try, in milliseconds. */
const NEW_TRIES = [1_000, 2_000];

/**
 * The only function that calls orga: sends JSON, and returns the JSON object of the answer. `accept`
 * lists the refusals the command handles itself: it then gets `{ refused: status }`. Any other one is
 * `Down`, as is a failure, once it was tried three times: what is sent must bear to be sent again,
 * as orga may have handled it before its answer was lost.
 */
async function request(address, method, route, { accept = [], ...sent } = {}) {
  for (const wait of [...NEW_TRIES, null]) {
    const { status, answer } = (await tryRequest(address, method, route, sent)) ?? {};
    if (status === 200) return answer;
    if (accept.includes(status)) return { refused: status };
    // A refusal would be the same again.
    if (status || wait === null) throw new Down();
    await sleep(wait);
  }
}

/**
 * One try: the status and the JSON object of orga's answer, a success or a refusal. Null when it
 * failed: no answer in 10 seconds, no connection, an error of the server, a redirection, which is
 * never followed as the secret goes nowhere else, or an answer without the header that orga gives
 * all of its own, such as the page of a proxy.
 */
async function tryRequest(address, method, route, { secret, body }) {
  try {
    const response = await fetch(`${address}/api/cli${route}`, {
      method,
      headers: {
        ...(secret && { Authorization: `Bearer ${secret}` }),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const { status } = response;
    const answer = await response.json();
    const answered = status === 200 || (status >= 400 && status < 500);
    return answered && response.headers.has("Orga-Cli") ? { status, answer } : null;
  } catch {
    return null;
  }
}

/**
 * The same, with the access of this computer. Without one, the command stops. Once orga says that it
 * was withdrawn, it is erased from this computer, and the command stops too.
 */
async function requestConnected(method, route, { body, accept = [] } = {}) {
  const connection = readConnection();
  if (!connection) throw new Refusal(SAY.notConnected);
  const { address, secret } = connection;
  const answer = await request(address, method, route, { secret, body, accept: [401, ...accept] });
  if (answer.refused !== 401) return answer;
  disconnect();
  throw new Withdrawn();
}

class Withdrawn extends Refusal {
  constructor() {
    super(SAY.withdrawn);
  }
}

/** The connection of this computer, checked with orga, or null without one or once withdrawn. */
async function currentAccess() {
  const connection = readConnection();
  if (!connection) return null;
  try {
    const { email, computer } = await requestConnected("GET", "/acces");
    return { address: connection.address, email, computer };
  } catch (error) {
    if (error instanceof Withdrawn) return null;
    throw error;
  }
}

/** The origin of the address a person gives, refused when an access would travel in clear. */
function originOf(address) {
  const url = /^https?:\/\//i.test(address) && URL.canParse(address) ? new URL(address) : null;
  if (url?.protocol === "https:" || url?.hostname === "localhost") return url.origin;
  throw new Refusal(SAY.refusedAddress);
}

/** The name of this computer. A Mac adds « .local » to the one its owner knows. */
const computerName = () => os.hostname().replace(/\.local$/i, "");

/**
 * Opens a page in the browser: only with a screen, which Linux tells by these variables. Its address
 * is displayed too, so a failure stops nothing.
 */
function openInBrowser(page) {
  const mac = process.platform === "darwin";
  if (!mac && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  const opener = spawn(mac ? "open" : "xdg-open", [page], { stdio: "ignore", detached: true });
  opener.on("error", () => {});
  opener.unref();
}

// ——— The connection of this computer ———
//
// `connexion.json` holds the address of orga, kept even without an access, then the email of the
// account and the name of the computer. The secret of the access is in the Keychain on a Mac, and in
// the file `secret` elsewhere. ORGA_CONFIG_DIR names another folder, which then holds all of it.

const FOLDER = path.resolve(
  process.env.ORGA_CONFIG_DIR || path.join(os.homedir(), ".config", "orga"),
);
const CONNECTION_FILE = path.join(FOLDER, "connexion.json");
const secrets =
  process.platform === "darwin" && !process.env.ORGA_CONFIG_DIR
    ? keychain()
    : secretFile(path.join(FOLDER, "secret"));

/** The connection this computer keeps, or null: it may have been withdrawn since. */
function readConnection() {
  const { address, email, computer } = readConnectionFile();
  const secret = address && email ? secrets.read(address) : null;
  return secret ? { address, email, computer, secret } : null;
}

const rememberedAddress = () => readConnectionFile().address;

/** Keeps the address alone: this computer is not connected. */
const rememberAddress = (address) => writeConnectionFile({ address });

/** The secret first: an address and an email without it are no connection. */
function connect({ address, email, computer, secret }) {
  secrets.write(address, secret);
  writeConnectionFile({ address, email, computer });
}

/** Forgets the access, and keeps the address. */
function disconnect() {
  const { address } = readConnectionFile();
  writeConnectionFile({ address });
  secrets.erase(address);
}

function readConnectionFile() {
  const text = readOwnFile(CONNECTION_FILE);
  if (text === null) return {};
  try {
    return { ...JSON.parse(text) };
  } catch {
    throw new Refusal(SAY.cannotRead(CONNECTION_FILE, "ce n'est pas du JSON"));
  }
}

const writeConnectionFile = (connection) =>
  writeOwnFile(CONNECTION_FILE, `${JSON.stringify(connection, null, 2)}\n`);

function secretFile(file) {
  return {
    read: () => readOwnFile(file)?.trim() || null,
    write: (_address, secret) => writeOwnFile(file, `${secret}\n`),
    erase: () => orRefuse(SAY.cannotWrite, file, () => rmSync(file, { force: true })),
  };
}

/** The Keychain, through macOS's own program. One entry for each address of orga. */
function keychain() {
  const security = (args, input) => {
    const { status, stdout } = spawnSync("/usr/bin/security", args, { input, encoding: "utf8" });
    return { status, stdout: stdout ?? "" };
  };
  const entry = (address) => ["-s", "orga-cli", "-a", address];
  const read = (address) => {
    const { status, stdout } = security(["find-generic-password", ...entry(address), "-w"]);
    return (status === 0 && stdout.trim()) || null;
  };
  return {
    read,
    write(address, secret) {
      // On its standard input: any program of the machine can read the arguments of another. An
      // origin and a hexadecimal secret hold nothing to escape. It says little when it fails, so the
      // secret is read again.
      const add = ["add-generic-password", "-U", ...entry(address), "-w", secret];
      security(["-i"], `${add.join(" ")}\n`);
      if (read(address) !== secret) throw new Refusal(SAY.keychainRefused);
    },
    erase(address) {
      const { status } = security(["delete-generic-password", ...entry(address)]);
      // 44: there is no such entry.
      if (status !== 0 && status !== 44) throw new Refusal(SAY.keychainKept);
    },
  };
}

// ——— Files ———

/** The text of a file, or null when there is none. */
function readOwnFile(file) {
  return orRefuse(SAY.cannotRead, file, () => {
    try {
      return readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  });
}

/** Writes a file that only its owner can read, whole or not at all. */
function writeOwnFile(file, text) {
  const next = `${file}.${randomUUID()}`;
  orRefuse(SAY.cannotWrite, file, () => {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(next, text, { mode: 0o600, flag: "wx" });
      renameSync(next, file);
    } catch (error) {
      rmSync(next, { force: true });
      throw error;
    }
  });
}

/** Does something with a file. When the system refuses, the command stops with this sentence. */
function orRefuse(sentence, file, work) {
  try {
    return work();
  } catch (error) {
    throw new Refusal(sentence(file, reasonOf(error)));
  }
}

const REASONS = {
  EACCES: "l'accès est refusé",
  EPERM: "l'accès est refusé",
  EROFS: "le disque est en lecture seule",
  ENOSPC: "le disque est plein",
  EDQUOT: "le disque est plein",
  EISDIR: "c'est un dossier",
  ENOTDIR: "un des dossiers de ce chemin est un fichier",
  EEXIST: "un des dossiers de ce chemin est un fichier",
  ELOOP: "ses liens symboliques tournent en rond",
};

/** Why the system refused, in French. */
const reasonOf = (error) => REASONS[error.code] ?? error.code ?? error.message;

// ——— Running ———

/** Prints a result. */
const say = (text) => process.stdout.write(`${text}\n`);

/** The command these arguments name, of two words or one, or undefined when none takes them. */
function commandOf(args) {
  for (const words of [2, 1]) {
    const name = args.slice(0, words).join(" ");
    if (args.length < words || !Object.hasOwn(COMMANDS, name)) continue;
    const { run, most } = COMMANDS[name];
    const rest = args.slice(words);
    if (rest.length <= most) return () => run(rest);
  }
}

try {
  const command = commandOf(process.argv.slice(2));
  if (!command) throw new Refusal(SAY.unknownCommand);
  await command();
} catch (error) {
  const known = error instanceof Refusal;
  process.stderr.write(`${known ? error.message : SAY.unexpected(reasonOf(error))}\n`);
  // Not process.exit(), which could cut what is still being printed.
  process.exitCode = 1;
}
