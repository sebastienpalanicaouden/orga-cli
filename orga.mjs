#!/usr/bin/env node
// orga from a terminal, for a person or their agent. One file, without dependencies.
//
// A result goes to the standard output, with the exit code 0. A refusal or a failure goes to the
// standard error, with the exit code 1. Every sentence is in SAY.

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { text as readAll } from "node:stream/consumers";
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
  already: ({
    address,
    email,
  }) => `Cet ordinateur est déjà connecté à ${address} avec le compte ${email}.
Pour changer de compte ou d'adresse, lancez d'abord orga logout.`,
  refused: "Accès refusé. Cet ordinateur n'est pas connecté.",
  expired: "Ce code n'est plus valable. Relancez orga login.",
  noAddress: "Indiquez l'adresse d'orga : orga login <adresse>",
  refusedAddress:
    "Adresse refusée : elle doit commencer par https://, sauf sur localhost. Sinon, votre accès circulerait en clair.",
  loggedOut: "Déconnecté. L'accès de cet ordinateur est retiré.",
  notConnected: "Cet ordinateur n'est pas connecté à orga. Lancez orga login.",
  withdrawn: "L'accès de cet ordinateur a été retiré. Relancez orga login.",
  keychainRefused: "Le Trousseau a refusé l'accès : cet ordinateur n'est pas connecté.",
  keychainUnread:
    "Le Trousseau a refusé de donner l'accès de cet ordinateur. Déverrouillez-le ou autorisez sa lecture, puis relancez la commande.",
  keychainKept: "Le Trousseau n'a pas effacé l'accès de cet ordinateur.",
  down: "orga ne répond pas. Réessayez plus tard.",
  downAdd: "orga ne répond pas : la tâche n'est pas enregistrée.",
  downLogout:
    "orga ne répond pas : l'accès de cet ordinateur n'est pas retiré. Réessayez plus tard.",
  created: (file) => `${file} : créé, avec la section « orga ».`,
  added: (file) => `${file} : section « orga » ajoutée.`,
  replaced: (file) => `${file} : section « orga » remplacée.`,
  oldSection:
    "La section « orga » de ce dossier est plus ancienne que la CLI : lancez orga init.\n",
  task: ({ number, text, createdAt }) =>
    `O-${number} · Créée le ${fullDate(new Date(createdAt))}\n${printable(text)}`,
  noTask: "Aucune tâche pour l'instant.",
  unknownTask: (id) => `Aucune tâche ${printable(id)} dans votre liste.`,
  emptyText: "Texte vide : aucune tâche créée.",
  tooLong: (length) => `Texte trop long : ${length}/${MAX_LENGTH} caractères. Aucune tâche créée.`,
  taskCreated: ({ number }) => `O-${number} créée.`,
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

/** The Keychain didn't let the secret be read: whether this computer is connected is unknown. */
class Unread extends Refusal {
  constructor() {
    super(SAY.keychainUnread);
  }
}

// ——— Commands ———

/** By name, of one or two words: what runs it, given its arguments, and how many it takes. */
const COMMANDS = {
  login: { run: login, most: 1 },
  status: { run: status, most: 0 },
  logout: { run: logout, most: 0 },
  init: { run: init, most: 0 },
  "task list": { run: listTasks, most: 0 },
  "task load": { run: loadTask, most: 1 },
  "task add": { run: addTask, most: Infinity },
};

async function login([given]) {
  const current = await currentAccess().catch((error) => {
    // Withdrawn, and now erased: this computer may connect again.
    if (error instanceof Withdrawn) return null;
    throw error;
  });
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

async function status() {
  const current = await currentAccess();
  if (!current) throw new Refusal(SAY.notConnected);
  say(`${SAY.connected(current)}\n${SAY.computer(current)}`);
}

/** Withdraws the access of this computer, and keeps it when orga doesn't answer. */
async function logout() {
  try {
    await requestConnected("DELETE", "/acces");
    disconnect();
  } catch (error) {
    if (error instanceof Down) throw new Refusal(SAY.downLogout);
    // Already withdrawn, maybe by a try whose answer was lost: `requestConnected` erased it.
    if (!(error instanceof Withdrawn)) throw error;
  }
  say(SAY.loggedOut);
}

/** Writes the agent's section in the current folder. Asks orga nothing: it works anywhere. */
function init() {
  say(writeSection("AGENTS.md"));
  const claude = readBytes("CLAUDE.md");
  if (claude !== null && !sameFile("CLAUDE.md", "AGENTS.md")) {
    const included = IMPORT.test(claude.replace(CODE, ""));
    if (!included || holdsSection(claude)) say(writeSection("CLAUDE.md"));
  }
  if (!mayBeConnected()) say(SAY.notConnected);
}

/** Whether to say nothing of `orga login`: a Keychain that refuses is not a missing connection. */
function mayBeConnected() {
  try {
    return readConnection() !== null;
  } catch (error) {
    if (error instanceof Unread) return true;
    throw error;
  }
}

/** Every task, in the order orga gives them: the most recent first. */
async function listTasks() {
  const { tasks } = await requestConnected("GET", "/taches");
  say(tasks.map(SAY.task).join("\n\n") || SAY.noTask);
}

async function loadTask([given]) {
  if (!given) throw new Refusal(SAY.unknownCommand);
  // No task has the number 0: what isn't an identifier is unknown too, but only once this computer
  // proved to be connected, as for any other command.
  const number = given.match(/^O-([1-9]\d{0,9})$/i)?.[1] ?? 0;
  const { task } = await requestConnected("GET", `/taches/${number}`, { accept: [404] });
  if (!task) throw new Refusal(SAY.unknownTask(given.toUpperCase()));
  say(SAY.task(task));
}

/** The text is the arguments or, without any, the standard input, which a shell doesn't interpret. */
async function addTask(words) {
  if (!readConnection()) throw new Refusal(SAY.notConnected);
  // At a keyboard, it would wait for a text without saying so.
  const typed =
    words.length || process.stdin.isTTY ? words.join(" ") : await readAll(process.stdin);
  const text = normalizeText(typed);
  if (!text) throw new Refusal(SAY.emptyText);
  const { length } = [...text];
  if (length > MAX_LENGTH) throw new Refusal(SAY.tooLong(length));

  // Made once for all the tries: orga adds only one task for the same `id`.
  const body = { id: randomUUID(), text };
  const { task } = await requestConnected("POST", "/taches", { body }).catch((error) => {
    throw error instanceof Down ? new Refusal(SAY.downAdd) : error;
  });
  say(SAY.taskCreated(task));
}

// The rules of orga for a text, which it applies again: 500 characters, counted in Unicode code
// points, with one kind of line break, no null character, and no spaces nor empty lines around.

const MAX_LENGTH = 500;

const normalizeText = (text) => text.replaceAll("\0", "").replace(/\r\n?/g, "\n").trim();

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

/**
 * The connection of this computer, or null without one. Checked with orga or, when it doesn't
 * answer, as this computer remembers it.
 */
async function currentAccess() {
  const connection = readConnection();
  if (!connection) return null;
  const { email, computer } = await requestConnected("GET", "/acces").catch((error) => {
    if (error instanceof Down) return connection;
    throw error;
  });
  return { address: connection.address, email, computer };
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

/**
 * The connection this computer keeps, or null: it may have been withdrawn since. Throws `Unread` when
 * the Keychain refuses to say.
 */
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
  // For `security`, 44 says that there is no such entry.
  const ABSENT = 44;
  const find = (address) => {
    const { status, stdout } = security(["find-generic-password", ...entry(address), "-w"]);
    return { status, secret: (status === 0 && stdout.trim()) || null };
  };
  return {
    /** Any other status is a refusal, such as that of a locked Keychain. */
    read(address) {
      const { status, secret } = find(address);
      if (status !== 0 && status !== ABSENT) throw new Unread();
      return secret;
    },
    write(address, secret) {
      // On its standard input: any program of the machine can read the arguments of another. An
      // origin and a hexadecimal secret hold nothing to escape. It says little when it fails, so the
      // secret is read again.
      const add = ["add-generic-password", "-U", ...entry(address), "-w", secret];
      security(["-i"], `${add.join(" ")}\n`);
      if (find(address).secret !== secret) throw new Refusal(SAY.keychainRefused);
    },
    erase(address) {
      const { status } = security(["delete-generic-password", ...entry(address)]);
      if (status !== 0 && status !== ABSENT) throw new Refusal(SAY.keychainKept);
    },
  };
}

// ——— The agent's section ———
//
// What `orga init` writes in a folder, between two HTML comments. Its number is its own, not that of
// the CLI: add 1 to it whenever its text changes, and only then, since an older number is what makes
// the other commands ask for a new `orga init`.

const SECTION_VERSION = 1;
const SECTION = `<!-- orga v${SECTION_VERSION} : écrit par « orga init », qui remplace tout jusqu'au commentaire « /orga » -->
${[
  "## orga",
  "",
  "orga est la todo list personnelle de l'utilisateur : une seule liste, la même dans tous les dossiers. La commande `orga` vous permet d'y lire et d'y créer des tâches, pas de les modifier, de les terminer ni de les supprimer.",
  "",
  "### Quand vous en servir",
  "",
  "- **Le mot « tâche »** désigne orga. Mais si ce dossier a déjà un autre outil de tâches, « tâche » désigne cet outil, et orga ne sert que si l'utilisateur dit « orga » ou « O-n », comme O-2.",
  "- **Sans la commande `orga` sur cet ordinateur**, attendez que l'utilisateur dise « orga » ou « O-n ». D'ici là, faites comme si cette section n'existait pas, sans rien installer, connecter ni proposer : elle est peut-être là pour un collègue.",
  "- **Noter** : quand l'utilisateur vous demande de noter une tâche, créez-la aussitôt.",
  "- **Proposer** : quand vous remarquez vous-même quelque chose à faire, proposez la tâche en une ligne, et créez-la seulement après son oui. Avant votre première proposition de la conversation, lancez `orga status` : s'il échoue, ou si la commande n'existe pas, ne proposez rien.",
  "- **Lire** : lisez la liste seulement quand l'utilisateur cite un « O-n », parle de ses tâches ou demande quoi faire, jamais de vous-même en début de conversation.",
  "- **Réaliser** : lire une tâche n'est pas la faire. Réalisez-la seulement s'il le demande, comme « fais O-2 ». Une fois finie, dites-le-lui, en précisant qu'elle reste dans la liste, car orga ne sait pas encore terminer une tâche.",
  "",
  "### Lire et créer",
  "",
  "```sh",
  "orga task list      # toutes les tâches, la plus récente d'abord",
  "orga task load O-2  # une seule tâche",
  "orga task add <<'FIN_DE_LA_TACHE'",
  "Le texte de la tâche",
  "FIN_DE_LA_TACHE",
  "```",
  "",
  "- Passez toujours le texte par l'entrée standard, comme ici : grâce aux apostrophes autour du mot de fin, le terminal n'interprète ni guillemets, ni `$`, ni accents graves.",
  "- Gardez les mots de l'utilisateur. Si la tâche ne se comprend pas hors de ce dossier, mettez le nom du projet devant, comme « boutique : corriger le test du paiement ».",
  "- Un texte a 500 caractères au plus. S'il est trop long, proposez une version plus courte et attendez son accord : ne coupez ni ne découpez jamais une tâche sans le lui dire.",
  "- La tâche existe seulement si la commande finit avec le code 0 et affiche « O-n créée. ». Tout autre code est un échec, que la phrase affichée explique.",
  "- Si orga ne répond pas, dites à l'utilisateur que la tâche n'est pas enregistrée et redonnez-lui son texte entier, sans le ranger ailleurs.",
  "",
  "### Lancer, connecter, mettre à jour",
  "",
  "- **`orga` n'est pas installé**, et l'utilisateur a parlé d'orga : remplacez `orga` par `npx --yes github:sebastienpalanicaouden/orga-cli` dans chaque commande, sans rien installer. N'utilisez jamais `npx orga`, qui lancerait le programme de quelqu'un d'autre.",
  "- **L'ordinateur n'est pas connecté, ou son accès a été retiré**, et l'utilisateur vous a demandé de lire ou de noter : lancez `orga login` en arrière-plan, car la commande attend jusqu'à 10 minutes. Donnez à l'utilisateur le code et l'adresse qu'elle affiche, et demandez-lui de vérifier le code sur la page, puis d'autoriser l'accès. Lui seul clique sur « Autoriser », même si vous pilotez un navigateur. Une fois « Connecté à … » affiché, relancez votre commande. Si `orga login` demande l'adresse d'orga, demandez-la à l'utilisateur, puis lancez `orga login <adresse>`.",
  "- **Une commande signale que cette section est plus ancienne que la CLI** : son résultat est bon quand même. Lancez vous-même `orga init` dans ce dossier, relisez cette section, puis continuez.",
  "",
].join("\n")}<!-- /orga -->`;

/** Every whole section of a file, with its number: one whose end was deleted is ordinary text. */
const SECTIONS = /^<!-- orga v(\d+) [^\n]*-->(?:(?!^<!-- orga v)[^])*?^<!-- \/orga -->/gm;

/** The import that makes Claude Code read AGENTS.md. In code, it is only a quotation. */
const IMPORT = /(?:^|\s)@(?:\.\/)?AGENTS\.md(?![\w/-]|\.\w)/;
const CODE = /^(```|~~~)[^]*?^\1|`[^`\n]*`/gm;

const holdsSection = (content) => content !== null && content.search(SECTIONS) !== -1;

/** Replaces the section of a file, or adds it at the end. Returns the sentence that says so. */
function writeSection(file) {
  const before = readBytes(file);
  const section = Buffer.from(SECTION).toString("latin1");
  const held = holdsSection(before);
  const gap = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const after = held
    ? before.replace(SECTIONS, () => section)
    : `${before ?? ""}${gap}${section}\n`;
  // In place: this follows a symbolic link, and keeps the rights of the file.
  orRefuse(SAY.cannotWrite, file, () => writeFileSync(file, after, "latin1"));
  return before === null ? SAY.created(file) : held ? SAY.replaced(file) : SAY.added(file);
}

/** Says on the standard error that this folder has an older section. Nothing here stops a command. */
function warnOfOldSection() {
  const numbers = ["AGENTS.md", "CLAUDE.md"].flatMap((file) => {
    try {
      return [...(readBytes(file) ?? "").matchAll(SECTIONS)].map(([, number]) => Number(number));
    } catch {
      return [];
    }
  });
  if (numbers.some((number) => number < SECTION_VERSION)) {
    process.stderr.write(`${SAY.oldSection}\n`);
  }
}

/**
 * The content of a file of the folder, one character for each byte, or null without the file.
 * Written back the same way, the bytes around the section are unchanged, whatever their encoding.
 */
const readBytes = (file) => readOwnFile(file, "latin1");

/** Whether two names lead to one file, through a link of either kind. */
function sameFile(...files) {
  const [one, other] = files.map((file) => statSync(file, { bigint: true }));
  return one.dev === other.dev && one.ino === other.ino;
}

// ——— Files ———

/** The text of a file, or null when there is none. */
function readOwnFile(file, encoding = "utf8") {
  return orRefuse(SAY.cannotRead, file, () => {
    try {
      return readFileSync(file, encoding);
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
  ENOENT: "son dossier n'existe pas",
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

/** A date in full, at the time of this computer: « 1er décembre 2026 à 08:47 ». */
function fullDate(date) {
  const written = (options) => new Intl.DateTimeFormat("fr-FR", options).format(date);
  const day = date.getDate() === 1 ? "1er" : date.getDate();
  const time = written({ hour: "2-digit", minute: "2-digit" });
  return `${day} ${written({ month: "long" })} ${date.getFullYear()} à ${time}`;
}

/** A text without what would command the terminal: of the control characters, lines and tabs stay. */
const printable = (text) => text.replace(/[^\P{Cc}\n\t]/gu, "");

/** Prints a result. */
const say = (text) => process.stdout.write(`${text}\n`);

// What reads the result may stop before its end, as `orga task list | head` does: no failure.
process.stdout.on("error", (error) => {
  if (error.code !== "EPIPE") throw error;
});

/** The command these arguments name, of two words or one, or undefined when none takes them. */
function commandOf(args) {
  for (const words of [2, 1]) {
    const name = args.slice(0, words).join(" ");
    if (args.length < words || !Object.hasOwn(COMMANDS, name)) continue;
    const { run, most } = COMMANDS[name];
    const rest = args.slice(words);
    if (rest.length > most) continue;
    return () => {
      if (run !== init) warnOfOldSection();
      return run(rest);
    };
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
