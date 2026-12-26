# Silk for Visual Studio Code

Language support for [Silk](https://github.com/silk-lang/silk) `.silk` files.

The extension highlights Silk, matches brackets, toggles comments and continues documentation
comments. It also starts the compiler's language server, `silk lsp`, which provides:

- errors as you type
- hover, go to definition, find references and rename
- completion, inlay hints and semantic highlighting
- completion of modules and names in imports, and of names that are not imported yet, which adds
  the import. A quick fix imports a name that is already in the code.
- the document outline, workspace symbols and reference counts above declarations
- Format Document

**Silk Standard Library** in the Explorer lists every module with its functions and types. Click one
to read its source, or point at it for its documentation. Go to Symbol in Workspace searches the
library too.

## Set up

Install [Silk](https://github.com/silk-lang/silk#install):

```sh
curl -fsSL https://releases.silklang.org/install.sh | sh
```

The extension finds `silk` on `PATH` or in `~/.silk/bin`, where the installer puts it. To use a
compiler you built, set `silk.path` to its full path. The server needs a release that ships
`silk-lsp` next to `silk`. The extension says so when yours does not. After you install another
release, run **Silk: Restart Language Server**.

Each workspace folder gets its own server, started in that folder. Imports resolve through the
nearest `silk.toml`, so a project needs no build first. Build once to fetch Git dependencies and to
create generated files. Go to definition into the standard library works too.

## Develop

```sh
bun install
bun run test      # client tests and grammar assertions
bun run build     # bundles src/extension.js into dist/extension.js
bun run package   # builds silk-<version>.vsix
```

Run `bun run build`, then open this folder in VS Code and press <kbd>F5</kbd> to launch an
Extension Development Host with the extension loaded. To install a build locally:

```sh
bun run package --out silk.vsix
code --install-extension silk.vsix --force
```

## Releases

Changesets manages the extension version and changelog. For a release-worthy change, run:

```sh
bun run changeset
```

Select `silk`, choose a patch/minor/major bump, and describe the user-visible change.
Commit the generated `.changeset/*.md` file with the implementation. Do not bump
`package.json` manually.

On `main`, the Release workflow runs the tests and opens or updates a
**Release Silk** pull request. That PR updates `package.json`, refreshes `bun.lock`,
generates `CHANGELOG.md`, and consumes the pending changesets. Merge it to publish
the new version to the VS Code Marketplace.

With no pending changesets, the workflow builds `silk.vsix` and publishes that exact
artifact using Microsoft Entra authentication. Already-published versions are skipped;
authentication and other publishing errors still fail the job. To retry a failed
publish, rerun the workflow or manually dispatch **Release** on `main`.
Select **verify-only** when manually dispatching to print the Marketplace identity ID
and check publisher permissions without uploading a VSIX. Use this for initial
identity authorization and subsequent authentication checks.

The package is marked `private` to prevent npm publication; Changesets is configured
to version it anyway. Do not use `changeset publish`: releases go through `vsce`.

### One-time publishing setup

1. In the `silk-lang` organization's **Settings → Actions → General**, allow GitHub
   Actions to create and approve pull requests, then enable the same option in this
   repository. Organization policy must permit the repository setting.
2. Use the repository's `marketplace` GitHub environment, restricted to the `main`
   branch. Create a Microsoft Entra publishing identity and configure its GitHub
   federated credential with:
   - Issuer: `https://token.actions.githubusercontent.com`
   - Subject: `repo:silk-lang@316790127/silk-vscode@1422845127:environment:marketplace`
   - Audience: `api://AzureADTokenExchange`
   This repository uses GitHub's immutable OIDC subject format. In Entra's GitHub
   form, use organization ID `316790127` and repository ID `1422845127`, with entity
   type **Environment** and environment name `marketplace`.
3. Register the identity with Marketplace and grant it **Contributor** access to the
   `silk-lang` publisher, following Microsoft's
   [secure publishing setup](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#secure-automated-publishing-to-visual-studio-marketplace).
4. Add `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` as GitHub Actions **environment
   variables** on `marketplace`. These are identity IDs, not client secrets.

The publish job uses [Azure Login with OIDC](https://github.com/Azure/login#login-with-openid-connect-oidc-recommended)
and does not require an Azure subscription selection, a client secret, or `VSCE_PAT`.
The version-PR job has no Marketplace credentials or OIDC permission.

## Layout

| Path                            | Contents                                      |
| ------------------------------- | --------------------------------------------- |
| `icon.png`                     | Extension thumbnail for VS Code and Marketplace |
| `syntaxes/silk.tmLanguage.json` | TextMate grammar (`source.silk`)              |
| `language-configuration.json`   | Comments, brackets, auto-closing, indentation |
| `src/extension.js`              | Language client that starts `silk lsp`        |
| `src/library.js`                | The standard library in the Explorer          |
| `test/grammar/`                 | `vscode-tmgrammar-test` scope assertions      |
| `test/client/`                  | Tests of the language client                  |

The language client in `src/` is bundled with esbuild into `dist/extension.js`, the package's
`main`. All language features come from the server. The client adds `silk.showReferences`, the
command behind the reference counts.

## Grammar

The grammar follows the compiler's lexer and parser in
[`compiler/src/lang`](https://github.com/silk-lang/silk/tree/main/compiler/src/lang). Words such as
`effect`, `run`, `type` and `test` are keywords only where the parser reads them as such, and no
word is a keyword after a dot. When the language changes, update the grammar and add an assertion
under `test/grammar/`.

[silk-js](https://github.com/silk-lang/silk-js) publishes this grammar for Shiki and compares it
with its own tokenizer over the sources of the compiler.

## License

MIT
