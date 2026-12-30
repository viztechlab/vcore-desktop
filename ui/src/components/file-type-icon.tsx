'use client';

import type { ReactNode } from 'react';
import {
    Archive, Database, File as FileIcon, FileCode, FileCode2, FileJson, FileSpreadsheet, FileText, FileType, Film,
    Folder, FolderOpen, Image, Music, Presentation,
} from 'lucide-react';

/**
 * ONE file-icon table for every Cowork file list.
 *
 * The workspace explorer and the Source Control panel used to answer "what icon
 * does this file get" separately: the explorer had real type buckets, while the
 * panel drew a generic code file for everything - so a spreadsheet, a screenshot
 * and a query all looked identical in the change and commit lists. Sharing the
 * table keeps them readable and consistent.
 *
 * Two buckets are spelled out because they are what this project works on, not
 * just "some file":
 *   - DATABASE files (.db, .sqlite, .mdf, ...) get the cylinder;
 *   - QUERY files (.sql) get their own icon, distinct from a code file, so a
 *     query is findable at a glance in a list full of .ts.
 */
const ICON = 'w-3.5 h-3.5 shrink-0';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);

export function fileTypeIcon(name: string, opts: { isDir?: boolean; expanded?: boolean } = {}): ReactNode {
    if (opts.isDir) {
        return opts.expanded
            ? <FolderOpen className={`${ICON} text-amber-400/90`} />
            : <Folder className={`${ICON} text-amber-400/90`} />;
    }
    const n = (name ?? '').toLowerCase();
    // Database binaries FIRST: `.db` must never fall through to a text icon.
    if (/\.(db|db3|sqlite|sqlite3|duckdb|mdf|ldf|ndf|accdb|mdb|dbf)$/.test(n)) {
        return <Database className={`${ICON} text-teal-400`} />;
    }
    // A query is not "a source file". Same colour family as the database icon,
    // different glyph, so the two read as related but never get confused.
    if (n.endsWith('.sql')) {
        return <FileCode2 className={`${ICON} text-teal-400`} />;
    }
    if (/\.(xlsx?|csv|ods)$/.test(n)) return <FileSpreadsheet className={`${ICON} text-emerald-400`} />;
    if (/\.(zip|rar|7z|tar|gz|bz2)$/.test(n)) return <Archive className={`${ICON} text-[var(--text-muted)]`} />;
    if (/\.(docx?|rtf|odt)$/.test(n)) return <FileType className={`${ICON} text-sky-500`} />;
    if (/\.(pptx?|odp)$/.test(n)) return <Presentation className={`${ICON} text-orange-400`} />;
    if (n.endsWith('.pdf')) return <FileText className={`${ICON} text-red-400`} />;
    if (IMAGE_EXTS.has(n.split('.').pop() ?? '')) return <Image className={`${ICON} text-violet-400`} />;
    if (/\.(json|xml|yaml|yml|toml)$/.test(n)) return <FileJson className={`${ICON} text-sky-400`} />;
    if (/\.(js|ts|jsx|tsx|py|java|cs|cpp|c|h|sh|bat|ps1|mjs|cjs)$/.test(n)) return <FileCode className={`${ICON} text-sky-400`} />;
    if (/\.(mp4|mov|avi|mkv|webm)$/.test(n)) return <Film className={`${ICON} text-pink-400`} />;
    if (/\.(mp3|wav|ogg|flac|m4a)$/.test(n)) return <Music className={`${ICON} text-pink-400`} />;
    if (/\.(md|markdown|txt)$/.test(n)) return <FileText className={`${ICON} text-[var(--text-muted)]`} />;
    return <FileIcon className={`${ICON} text-[var(--text-muted)]`} />;
}

/** Last path segment, for lists that carry a repo-relative path instead of a name. */
export function baseName(path: string): string {
    const parts = String(path ?? '').split(/[\\/]/);
    return parts[parts.length - 1] || String(path ?? '');
}
