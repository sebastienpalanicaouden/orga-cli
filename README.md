# orga-cli

`orga`, la ligne de commande d'orga, une todo list pour smartphone et ordinateur. Elle permet de lire ses tâches et d'en créer depuis un terminal, ou de laisser un agent le faire.

Elle demande Node.js 22 ou plus, et marche sur Mac et Linux. Windows n'est pas vérifié.

## Installer

```sh
npm install --global github:sebastienpalanicaouden/orga-cli
```

La même commande la met à jour. Pour la lancer sans l'installer, plus lentement :

```sh
npx --yes github:sebastienpalanicaouden/orga-cli status
```

Ne lancez jamais `npx orga` : sur npm, ce nom est celui du programme de quelqu'un d'autre.

## Connecter un ordinateur

```sh
orga login https://orga.exemple.fr
```

La commande affiche un code et ouvre une page d'orga dans votre navigateur. Vérifiez que la page montre le même code, puis autorisez l'accès. Vous pouvez aussi ouvrir l'adresse affichée sur un autre appareil, par exemple si vous travaillez en SSH.

L'adresse est retenue : ensuite, `orga login` suffit. Elle doit commencer par `https://`, sauf sur `localhost`.

L'accès permet de lire vos tâches et d'en créer, jamais de toucher à votre compte ni à votre mot de passe. Tous les agents de l'ordinateur le partagent.

`orga status` dit à quelle adresse et avec quel compte l'ordinateur est connecté.

## Où est gardée la connexion

L'adresse d'orga, votre email et le nom de l'ordinateur sont dans `~/.config/orga/`. Le secret de l'accès est dans le Trousseau sur Mac et, ailleurs, dans ce même dossier, dans un fichier que vous seul pouvez lire. Il n'est jamais affiché.

La variable `ORGA_CONFIG_DIR` désigne un autre dossier, qui contient alors toute la connexion, secret compris : c'est une connexion à part, sans le Trousseau.

## Dans un script

Un résultat va sur la sortie standard, avec le code de sortie 0. Un refus ou une panne va sur la sortie d'erreur, avec le code 1.

## Licence

[MIT](LICENSE)
