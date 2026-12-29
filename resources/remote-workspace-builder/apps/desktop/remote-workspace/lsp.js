// Remote code intelligence uses the agent's pinned compiler API with project
// declarations resolved on the remote machine. Dispose each service after use.
'use strict';

const fs = require('fs');
const path = require('path');

/** Operations that need a position (line/character). */
const POSITION_OPS = new Set(['goToDefinition', 'findReferences', 'hover']);
/** Operations that work on the whole file. */
const FILE_OPS = new Set(['documentSymbol', 'diagnostics']);

// Never load executable packages from a user-selected project for read-only tools.
function resolveTypeScript() {
    try { return require(path.join(__dirname, 'node_modules', 'typescript')); }
    catch { return undefined; }
}

/** True when a language server can be started for this folder. */
function lspAvailable(rootFolder) {
    return !!resolveTypeScript(rootFolder);
}

/**
 * Run one LSP operation against a file in the shared folder.
 *
 * @param {string} rootFolder absolute shared folder
 * @param {string} absFile    absolute path of the file (already safePath'd)
 * @param {string} operation  goToDefinition | findReferences | hover | documentSymbol
 * @param {object} args       { line, character }
 * @returns {Promise<object>} the operation result, or throws with `.status`
 */
async function runLsp(rootFolder, absFile, operation, args) {
    const ts = resolveTypeScript(rootFolder);
    if (!ts) {
        const err = new Error('Update the agent to install its bundled TypeScript service.');
        err.status = 501;
        throw err;
    }
    if (!POSITION_OPS.has(operation) && !FILE_OPS.has(operation)) {
        const err = new Error('Unsupported LSP operation: ' + operation);
        err.status = 400;
        throw err;
    }
    if (!fs.existsSync(absFile)) {
        const err = new Error('File not found: ' + absFile);
        err.status = 404;
        throw err;
    }

    const content = fs.readFileSync(absFile, 'utf-8');
    const service = createService(ts, absFile, content);
    try {
        return await service.request(operation, {
            file: absFile,
            line: Math.max(1, Math.floor(Number(args?.line) || 1)),
            character: Math.max(0, Math.floor(Number(args?.character) || 1)),
        });
    } finally {
        service.close();
    }
}

/** One-shot TypeScript language service for a single file (read-only). */
function createService(ts, filePath, content) {
    const root = path.dirname(filePath);
    const host = {
        getScriptFileNames: () => [filePath],
        getScriptVersion: (f) => (f === filePath ? '1' : '0'),
        getScriptSnapshot: (f) => {
            if (f === filePath) return ts.ScriptSnapshot.fromString(content);
            try {
                return ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf-8'));
            } catch {
                return undefined;
            }
        },
        getCurrentDirectory: () => root,
        getCompilationSettings: () => ({ ...ts.getDefaultCompilerOptions(), allowJs: true, checkJs: true }),
        getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
        fileExists: (f) => f === filePath || fs.existsSync(f),
        readFile: (f) => (f === filePath ? content : fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : undefined),
        directoryExists: (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } },
        getDirectories: (d) => {
            try {
                return fs.readdirSync(d).filter((n) => {
                    try { return fs.statSync(path.join(d, n)).isDirectory(); } catch { return false; }
                });
            } catch { return []; }
        },
        readDirectory: (d) => { try { return fs.readdirSync(d); } catch { return []; } },
        useCaseSensitiveFileNames: () => process.platform !== 'win32',
        getNewLine: () => '\n',
        writeFile: () => undefined,
    };
    const ls = ts.createLanguageService(host, ts.createDocumentRegistry());

    // LSP positions are 1-based (line, character); the language service wants
    // a 0-based absolute character offset in the file.
    const toOffset = (line, character) => {
        const lines = content.split('\n');
        let off = 0;
        const lineIdx = Math.max(0, Math.min(line - 1, lines.length - 1));
        for (let i = 0; i < lineIdx; i++) off += lines[i].length + 1;
        return off + Math.max(0, character - 1);
    };
    const spanToPosition = (offset) => {
        const lines = content.split('\n');
        let acc = 0;
        for (let i = 0; i < lines.length; i++) {
            if (offset <= acc + lines[i].length) return { line: i + 1, character: offset - acc + 1 };
            acc += lines[i].length + 1;
        }
        return { line: lines.length, character: 1 };
    };
    const spanToLsp = (span) => {
        if (!span) return null;
        const start = spanToPosition(span.start);
        const end = spanToPosition(span.start + span.length);
        return { line: start.line, character: start.character, endLine: end.line, endCharacter: end.character };
    };
    const req = async (fn, fallback = null) => {
        try {
            const r = await Promise.race([
                Promise.resolve().then(fn),
                new Promise((_, rej) => setTimeout(() => rej(new Error('LSP request timed out')), 15000)),
            ]);
            return r ?? fallback;
        } catch (e) {
            throw new Error('LSP operation failed: ' + (e?.message ?? String(e)));
        }
    };

    return {
        async request(command, args) {
            const { file, line, character } = args ?? {};
            switch (command) {
                case 'goToDefinition': {
                    const pos = toOffset(line, character);
                    const defs = await req(() => ls.getDefinitionAtPosition(file, pos), []);
                    return {
                        definitions: (defs ?? []).map((d) => ({
                            file: d.fileName,
                            span: spanToLsp(d.textSpan),
                            contextSpan: d.contextSpan ? spanToLsp(d.contextSpan) : undefined,
                            kind: d.kind,
                            name: d.name,
                        })),
                    };
                }
                case 'findReferences': {
                    const pos = toOffset(line, character);
                    const refs = await req(() => ls.getReferencesAtPosition(file, pos), []);
                    return {
                        references: (refs ?? []).map((r) => ({
                            file: r.fileName,
                            span: spanToLsp(r.textSpan),
                            isWriteAccess: !!r.isWriteAccess,
                        })),
                    };
                }
                case 'hover': {
                    const pos = toOffset(line, character);
                    const info = await req(() => ls.getQuickInfoAtPosition(file, pos), null);
                    return {
                        hover: info
                            ? {
                                file,
                                line,
                                character,
                                text: (info.displayParts ?? []).map((d) => d.text).join(''),
                                documentation: (info.documentation ?? []).map((d) => d.text).join('\n'),
                            }
                            : null,
                    };
                }
                case 'diagnostics': {
                    const all = [...ls.getSyntacticDiagnostics(file), ...ls.getSemanticDiagnostics(file)];
                    return { total: all.length, items: all.slice(0, 100).map(d => ({
                        code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
                        span: spanToLsp({ start: d.start || 0, length: d.length || 0 }),
                    })) };
                }
                case 'documentSymbol': {
                    const tree = await req(() => ls.getNavigationTree(file), null);
                    const flatten = (node, depth = 0) => {
                        const out = [];
                        if (node?.text) {
                            out.push({
                                name: node.text,
                                kind: node.kind,
                                depth,
                                span: node.span ? spanToLsp(node.span) : undefined,
                                nameSpan: node.nameSpan ? spanToLsp(node.nameSpan) : undefined,
                            });
                        }
                        for (const child of node?.childItems ?? []) out.push(...flatten(child, depth + 1));
                        return out;
                    };
                    return { symbols: flatten(tree) };
                }
                default:
                    return { error: 'Unsupported LSP operation: ' + command };
            }
        },
        close() {
            try { ls.dispose(); } catch { /* ignore */ }
        },
    };
}

module.exports = { runLsp, lspAvailable };
