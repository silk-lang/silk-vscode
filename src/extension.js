// Runs the compiler's language server, `silk lsp`, over standard input and output for Silk
// documents. The server analyzes one root directory, so each workspace folder gets its own.
//
// Every Silk file has exactly one server, or VS Code would show each hover and definition once
// per server. The first folder's server also serves the compiler's standard library, so go to
// definition into the library keeps working there. Files outside every folder and library go to
// one more server, which lists them by path.
const vscode = require('vscode')
const { execFile } = require('node:child_process')
const { accessSync, constants, realpathSync, statSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { LanguageClient } = require('vscode-languageclient/node')
const { createLibrary } = require('./library')

const INSTALL_GUIDE = 'https://github.com/silk-lang/silk#install'

// Servers by workspace folder URI, each `{ client, library, watchers }`, where `library` is the
// standard library directory the server also serves; the empty key serves the files in `outside`.
// An entry without a client is a server that is starting or could not start. Once it answers,
// it is `ready`.
const servers = new Map()

// The paths of the open Silk files outside every folder and served library.
const outside = []

// The library in the Explorer comes from the first server that can list it.
const tree = createLibrary(
  () =>
    [...servers.values()].find(
      ({ ready, client }) => ready && client.initializeResult?.capabilities.experimental?.silkModules,
    )?.client,
)

const executable = (file) => {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

// The path of the compiler `silk.path` names, or undefined when there is none. The installer
// only prints the PATH change it needs, and an editor started from a desktop may not have it, so
// the default also looks where the installer puts the compiler.
const findCompiler = (cwd) => {
  const configured = vscode.workspace.getConfiguration('silk').get('path') || 'silk'
  if (path.basename(configured) !== configured) {
    const home = configured.replace(/^~(?=[/\\])/, os.homedir())
    const file = path.resolve(cwd ?? process.cwd(), home)
    return executable(file) ? file : undefined
  }
  const directories = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  if (configured === 'silk') {
    directories.push(path.join(process.env.SILK_HOME || path.join(os.homedir(), '.silk'), 'bin'))
  }
  return directories.map((directory) => path.join(directory, configured)).find(executable)
}

// Whether the compiler can start its language server. The first releases do not ship one.
const hasServer = (compiler, cwd) =>
  new Promise((resolve) => {
    execFile(compiler, ['lsp', '--version'], { cwd, timeout: 10_000 }, (error) => resolve(!error))
  })

// The standard library installed with a compiler, when it exists.
const libraryBeside = (compiler) => {
  try {
    const prefix = path.dirname(path.dirname(realpathSync(compiler)))
    const library = path.join(prefix, 'lib', 'silk', 'stdlib')
    return statSync(library).isDirectory() ? realpathSync(library) : undefined
  } catch {
    return undefined
  }
}

// A glob pattern for the path `file`, with glob syntax escaped so it matches literally.
const literal = (file) => file.replace(/\\/g, '/').replace(/[*?{}[\]]/g, (special) => `[${special}]`)

const under = (directory, file) => {
  const relative = path.relative(directory, file)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

// Whether `file` is in a library that a folder's server serves.
const inLibrary = (file) =>
  [...servers.values()].some((entry) => entry.library && under(entry.library, file))

// Whether a server already serves `file`, which is outside every folder.
const served = (file) => outside.includes(file) || inLibrary(file)

// Whether another folder's server already serves `library`.
const claimed = (key, library) =>
  [...servers].some(([other, entry]) => other !== key && entry.library === library)

const selectorFor = (key, folder, library) => {
  const filter = (pattern) => ({ scheme: 'file', language: 'silk', pattern })
  if (!key) {
    return outside.map((file) => filter(literal(file)))
  }
  const selector = [filter(`${literal(folder.uri.fsPath)}/**/*`)]
  if (library) {
    selector.push(filter(`${literal(library)}/**/*`))
  }
  return selector
}

const failed = async (message) => {
  const guide = 'Open install guide'
  if ((await vscode.window.showErrorMessage(message, guide)) === guide) {
    await vscode.env.openExternal(vscode.Uri.parse(INSTALL_GUIDE))
  }
}

// Starts the server for `folder` into `entry`. A restart or stop while this waits replaces
// `entry`, and this start then gives up.
const start = async (key, folder, entry) => {
  const cwd = folder?.uri.fsPath
  const compiler = findCompiler(cwd)
  if (!compiler) {
    void failed(
      'Cannot find the Silk compiler. Install Silk or set "silk.path", then run "Silk: Restart Language Server".',
    )
    return
  }
  const starts = await hasServer(compiler, cwd)
  if (servers.get(key) !== entry) {
    return
  }
  if (!starts) {
    void failed(
      `The Silk compiler at ${compiler} has no working language server. Install the latest release, ` +
        'then run "Silk: Restart Language Server".',
    )
    return
  }
  if (key) {
    const library = libraryBeside(compiler)
    entry.library = library && !claimed(key, library) ? library : undefined
    await reconcileOutside()
    if (servers.get(key) !== entry) return
  }
  // The server reads imports, manifests and C headers from disk, and must hear when they change.
  if (folder) {
    entry.watchers = ['**/*.{silk,c,h}', '**/{silk.toml,compile_commands.json}'].map((pattern) =>
      vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, pattern)),
    )
  }
  // Without a transport, the client speaks over stdio and adds no `--stdio` argument.
  const server = { command: compiler, args: ['lsp'], options: { cwd } }
  const client = new LanguageClient(
    'silk',
    folder ? `Silk (${folder.name})` : 'Silk',
    { run: server, debug: server },
    {
      documentSelector: selectorFor(key, folder, entry.library),
      workspaceFolder: folder,
      synchronize: { fileEvents: entry.watchers },
    },
  )
  entry.client = client
  try {
    await client.start()
    entry.ready = servers.get(key) === entry
    tree.refresh()
  } catch (error) {
    void vscode.window.showErrorMessage(
      `${compiler} could not start its language server (silk lsp). ${error?.message ?? ''}`.trim(),
    )
  }
}

// A server that starts or stops can claim an outside file or release one of the library.
const reconcileOutside = async () => {
  const files = vscode.workspace.textDocuments
    .filter((document) => document.languageId === 'silk' && document.uri.scheme === 'file'
      && !vscode.workspace.getWorkspaceFolder(document.uri))
    .map((document) => document.uri.fsPath)
    .filter((file) => !inLibrary(file))
  if (files.length === outside.length && files.every((file) => outside.includes(file))) return
  outside.splice(0, outside.length, ...files)
  await (files.length ? restart('') : stop(''))
}

const folderKey = (folder) => folder?.uri.toString() ?? ''

const folderOf = (key) =>
  key ? vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(key)) : undefined

const dispose = async (entry) => {
  entry?.watchers?.forEach((watcher) => watcher.dispose())
  // Disposes the client whatever state it is in, including after it gave up on a crashing server.
  await entry?.client?.dispose().catch(() => {})
}

const stop = async (key) => {
  const previous = servers.get(key)
  servers.delete(key)
  tree.refresh()
  await dispose(previous)
}

const reserve = (key) => {
  const entry = { client: undefined, library: undefined, watchers: undefined, ready: false }
  servers.set(key, entry)
  return entry
}

const restart = async (key) => {
  const previous = servers.get(key)
  const entry = reserve(key)
  await dispose(previous)
  if (servers.get(key) === entry) await start(key, folderOf(key), entry)
}

const restartAll = () => Promise.all([...servers.keys()].map(restart))

// Starts the server for a Silk document's folder unless one exists. A file outside every folder
// and served library joins the outside server's files, which restarts it to serve them.
const ensure = (document) => {
  if (document.languageId !== 'silk' || document.uri.scheme !== 'file') {
    return
  }
  const folder = vscode.workspace.getWorkspaceFolder(document.uri)
  if (!folder) {
    const file = document.uri.fsPath
    if (!served(file)) {
      outside.push(file)
      void restart('')
    }
    return
  }
  const key = folderKey(folder)
  if (!servers.has(key)) {
    void start(key, folder, reserve(key))
  }
}

// Runs a reference count shown above a declaration. The server sends plain JSON arguments, and
// the editor's own command takes its own types.
const showReferences = async (target, at) => {
  const uri = vscode.Uri.parse(target)
  const position = new vscode.Position(at.line, at.character)
  const locations = await vscode.commands.executeCommand('vscode.executeReferenceProvider', uri, position)
  await vscode.commands.executeCommand('editor.action.showReferences', uri, position, locations ?? [])
}

exports.activate = (context) => {
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration('silk.path')) {
        void restartAll()
      }
    }),
    vscode.workspace.onDidOpenTextDocument(ensure),
    vscode.workspace.onDidChangeWorkspaceFolders(async (event) => {
      for (const folder of event.removed) {
        await stop(folderKey(folder))
      }
      vscode.workspace.textDocuments.forEach(ensure)
      await reconcileOutside()
    }),
    vscode.window.registerTreeDataProvider('silk.library', tree.provider),
    vscode.commands.registerCommand('silk.restartServer', restartAll),
    vscode.commands.registerCommand('silk.library.search', () =>
      vscode.commands.executeCommand('workbench.action.showAllSymbols'),
    ),
    vscode.commands.registerCommand('silk.showReferences', showReferences),
  )
  vscode.workspace.textDocuments.forEach(ensure)
}

exports.deactivate = () =>
  Promise.all([...servers.values()].map((entry) => entry.client?.stop().catch(() => {})))
