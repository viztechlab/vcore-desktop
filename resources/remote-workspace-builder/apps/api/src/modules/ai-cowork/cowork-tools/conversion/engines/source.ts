/**
 * Source files: turn text INTO a program that prints it, and read a program as
 * text.
 *
 * The first direction mirrors p2r3/convert's `textToSource` handler exactly
 * (same skeletons, same escaping) because it is a fun, well-defined trick: a
 * .txt becomes a runnable .py/.js/.c/... that prints the original text.
 *
 * The second direction is our addition and the practically useful one: a
 * `.py` / `.js` / `.sql`-ish file is just text, so registering it as readable
 * text means `py -> pdf`, `js -> docx` and `css -> html` resolve through the
 * normal hubs instead of being "unsupported".
 */
import { registerConverter } from '../graph';

/** Skeleton builders, byte-for-byte the p2r3/convert ones. */
const SCAFFOLDS: Record<string, (text: string) => string> = {
    py: (text) => `print(${JSON.stringify(text)})`,
    js: (text) => `console.log(${JSON.stringify(text)});`,
    c: (text) => `#include <stdio.h>\n\nint main() { printf("%s\\n", ${JSON.stringify(text)}); }`,
    cpp: (text) => `#include <iostream>\n\nint main() { std::cout << ${JSON.stringify(text)} << std::endl; }`,
    go: (text) => `package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println(\`${text.replaceAll('`', '` + "`" + `')}\`)\n}\n`,
    bat: (text) => {
        const escaped = text
            .replaceAll('^', '^^').replaceAll('%', '%%').replaceAll('&', '^&')
            .replaceAll('|', '^|').replaceAll('<', '^<').replaceAll('>', '^>');
        const lines = escaped.split(/\r?\n/);
        const echos = lines.map((line) => (line.trim() === '' ? 'echo.\r\n' : `echo ${line}\r\n`));
        return `@echo off\r\n${echos.join('')}pause\r\n`;
    },
    sh: (text) => `#!/bin/sh\nprintf '%s\n' '${text.replaceAll("'", "'\"'\"'")}'`,
    csharp: (text) => `using System;\n\nConsole.WriteLine(@"${text.replaceAll('"', '""')}");\n\nConsole.Read();\n`,
    rs: (text) => {
        let count = 0;
        while (text.includes(`"${'#'.repeat(count)}`)) count += 1;
        const hashtags = '#'.repeat(count);
        return `fn main() { println!("{}", r${hashtags}"${text}"${hashtags}); }`;
    },
    // CSS has no line comments, and a stray "*/" would end the block early.
    css: (text) => `/*\n${text.replace(/\*\//g, '* /')}\n*/\n`,
    scss: (text) => text.split(/\r?\n/).map((line) => `// ${line}`).join('\n') + '\n',
    less: (text) => text.split(/\r?\n/).map((line) => `// ${line}`).join('\n') + '\n',
};

/** `cs` is the real C# extension; `csharp` is what the p2r3 registry calls it. */
SCAFFOLDS.cs = SCAFFOLDS.csharp;

/** Formats that are plain text when read, and printable programs when written. */
const CODE_FORMATS = ['c', 'cpp', 'csharp', 'cs', 'go', 'js', 'py', 'rs', 'sh', 'bat', 'css', 'scss', 'less'];

registerConverter({
    id: 'source',
    from: ['txt'],
    to: Object.keys(SCAFFOLDS),
    run: async (input, _from, to) => {
        const build = SCAFFOLDS[to];
        if (!build) throw new Error(`No source scaffold for ${to}.`);
        // Programmers expect LF; a CRLF from a Windows text file leaks into the
        // string literal otherwise.
        const text = input.toString('utf8').replace(/\r?\n/g, '\n');
        return Buffer.from(build(text), 'utf8');
    },
});

registerConverter({
    id: 'source',
    from: CODE_FORMATS,
    to: ['txt'],
    run: async (input) => input,
});
