/**
 * 3D meshes: OBJ, STL and PLY.
 *
 * These three are plain geometry - a vertex list and a face list - so they need a
 * parser, not three.js. (The formats that DO need a real loader are glTF/FBX/
 * DAE/3MF: they carry materials, skins and binary buffers.)
 *
 * STL is a triangle soup with no shared vertices, so obj -> stl -> obj duplicates
 * vertices. That is inherent to the format, not a bug.
 */
import { registerConverter } from '../graph';

interface Mesh {
    vertices: number[][];
    faces: number[][];
}

const isBinaryStl = (buf: Buffer): boolean => {
    if (buf.length < 84) return false;
    const count = buf.readUInt32LE(80);
    // A binary STL is exactly 84 + 50*n bytes; anything else is ASCII.
    return 84 + count * 50 === buf.length;
};

function parseObj(text: string): Mesh {
    const vertices: number[][] = [];
    const faces: number[][] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const parts = line.split(/\s+/);
        if (parts[0] === 'v') {
            vertices.push([Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0]);
        } else if (parts[0] === 'f') {
            const indices: number[] = [];
            for (const token of parts.slice(1)) {
                const first = Number(token.split('/')[0]);
                if (!Number.isFinite(first) || first === 0) continue;
                // OBJ indices are 1-based, and negatives count from the end.
                indices.push(first > 0 ? first - 1 : vertices.length + first);
            }
            // Fan-triangulate an n-gon.
            for (let i = 1; i + 1 < indices.length; i += 1) faces.push([indices[0], indices[i], indices[i + 1]]);
        }
    }
    if (!vertices.length || !faces.length) throw new Error('That OBJ has no vertices or no faces.');
    return { vertices, faces };
}

function parseStl(buf: Buffer): Mesh {
    const vertices: number[][] = [];
    const faces: number[][] = [];
    if (isBinaryStl(buf)) {
        const count = buf.readUInt32LE(80);
        for (let i = 0; i < count; i += 1) {
            const base = 84 + i * 50 + 12; // skip the normal
            const triangle = [0, 1, 2].map((v) => {
                const o = base + v * 12;
                return [buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8)];
            });
            const start = vertices.length;
            vertices.push(...triangle);
            faces.push([start, start + 1, start + 2]);
        }
        return { vertices, faces };
    }
    // ASCII: "vertex x y z" triples, three per facet.
    const text = buf.toString('utf8');
    if (!/^\s*solid/m.test(text)) throw new Error('Not an STL file.');
    const numbers = [...text.matchAll(/vertex\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)/g)]
        .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    for (let i = 0; i + 2 < numbers.length; i += 3) {
        const start = vertices.length;
        vertices.push(numbers[i], numbers[i + 1], numbers[i + 2]);
        faces.push([start, start + 1, start + 2]);
    }
    if (!faces.length) throw new Error('That ASCII STL has no facets.');
    return { vertices, faces };
}

/** PLY: ascii or binary_little_endian, arbitrary property order. */
function parsePly(buf: Buffer): Mesh {
    const headerEnd = buf.indexOf('end_header');
    if (headerEnd < 0) throw new Error('Not a PLY file (missing end_header).');
    const header = buf.toString('ascii', 0, headerEnd).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (header[0] !== 'ply') throw new Error('Not a PLY file (missing ply magic).');
    const format = header.find((l) => l.startsWith('format '))?.split(/\s+/)[1] ?? 'ascii';
    const elements: Array<{ name: string; count: number; props: Array<{ name: string; type: string; isList?: boolean; countType?: string }> }> = [];
    for (const line of header) {
        const parts = line.split(/\s+/);
        if (parts[0] === 'element') {
            elements.push({ name: parts[1], count: Number(parts[2]), props: [] });
        } else if (parts[0] === 'property') {
            const current = elements[elements.length - 1];
            if (!current) continue;
            if (parts[1] === 'list') current.props.push({ isList: true, countType: parts[2], type: parts[3], name: parts[4] });
            else current.props.push({ type: parts[1], name: parts[2] });
        }
    }
    let offset = headerEnd + 'end_header'.length;
    while (offset < buf.length && (buf[offset] === 0x0a || buf[offset] === 0x0d)) offset += 1;

    const vertices: number[][] = [];
    const faces: number[][] = [];

    if (format === 'ascii') {
        const tokens = buf.toString('ascii', offset).trim().split(/\s+/);
        let p = 0;
        for (const element of elements) {
            for (let i = 0; i < element.count; i += 1) {
                const values: Record<string, number | number[]> = {};
                for (const prop of element.props) {
                    if (prop.isList) {
                        const n = Number(tokens[p++]);
                        values[prop.name] = Array.from({ length: n }, () => Number(tokens[p++]));
                    } else {
                        values[prop.name] = Number(tokens[p++]);
                    }
                }
                collect(element.name, values, vertices, faces);
            }
        }
    } else if (format === 'binary_little_endian') {
        const sizes: Record<string, number> = {
            char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
            int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8,
        };
        const read = (type: string): number => {
            const size = sizes[type] ?? 4;
            let value = 0;
            if (type.startsWith('float') || type === 'double') value = size === 8 ? buf.readDoubleLE(offset) : buf.readFloatLE(offset);
            else if (size === 1) value = buf.readUInt8(offset);
            else if (size === 2) value = buf.readUInt16LE(offset);
            else value = buf.readInt32LE(offset);
            offset += size;
            return value;
        };
        for (const element of elements) {
            for (let i = 0; i < element.count; i += 1) {
                const values: Record<string, number | number[]> = {};
                for (const prop of element.props) {
                    if (prop.isList) {
                        const n = read(prop.countType ?? 'uchar');
                        values[prop.name] = Array.from({ length: n }, () => read(prop.type));
                    } else {
                        values[prop.name] = read(prop.type);
                    }
                }
                collect(element.name, values, vertices, faces);
            }
        }
    } else {
        throw new Error(`Unsupported PLY format: ${format} (ascii and binary_little_endian only).`);
    }
    if (!vertices.length) throw new Error('That PLY has no vertices.');
    return { vertices, faces };
}

function collect(name: string, values: Record<string, number | number[]>, vertices: number[][], faces: number[][]): void {
    if (name === 'vertex') {
        vertices.push([Number(values.x ?? 0), Number(values.y ?? 0), Number(values.z ?? 0)]);
        return;
    }
    const list = values.vertex_indices ?? values.vertex_index;
    if (Array.isArray(list)) {
        const idx = list.map(Number);
        for (let i = 1; i + 1 < idx.length; i += 1) faces.push([idx[0], idx[i], idx[i + 1]]);
    }
}

function triangleNormal(a: number[], b: number[], c: number[]): number[] {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    return [n[0] / len, n[1] / len, n[2] / len];
}

function toStl(mesh: Mesh): Buffer {
    const header = Buffer.alloc(84, 0);
    header.write('Binary STL from VCORE', 0, 'ascii');
    header.writeUInt32LE(mesh.faces.length, 80);
    const body = Buffer.alloc(mesh.faces.length * 50);
    mesh.faces.forEach((face, i) => {
        const [a, b, c] = face.map((idx) => mesh.vertices[idx] ?? [0, 0, 0]);
        const normal = triangleNormal(a, b, c);
        let o = i * 50;
        for (const value of [...normal, ...a, ...b, ...c]) {
            body.writeFloatLE(Number(value) || 0, o);
            o += 4;
        }
        body.writeUInt16LE(0, o);
    });
    return Buffer.concat([header, body]);
}

function toObj(mesh: Mesh): Buffer {
    const lines: string[] = ['# converted by VCORE'];
    for (const v of mesh.vertices) lines.push(`v ${v[0]} ${v[1]} ${v[2]}`);
    for (const f of mesh.faces) lines.push(`f ${f.map((i) => i + 1).join(' ')}`);
    return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

function toPly(mesh: Mesh): Buffer {
    const lines: string[] = [
        'ply',
        'format ascii 1.0',
        `element vertex ${mesh.vertices.length}`,
        'property float x',
        'property float y',
        'property float z',
        `element face ${mesh.faces.length}`,
        'property list uchar int vertex_indices',
        'end_header',
    ];
    for (const v of mesh.vertices) lines.push(`${v[0]} ${v[1]} ${v[2]}`);
    for (const f of mesh.faces) lines.push(`${f.length} ${f.join(' ')}`);
    return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

const MESH_IN = ['obj', 'stl', 'ply'];
const MESH_OUT = ['obj', 'stl', 'ply'];

function parseMesh(input: Buffer, from: string): Mesh {
    if (from === 'obj') return parseObj(input.toString('utf8'));
    if (from === 'stl') return parseStl(input);
    return parsePly(input);
}

function writeMesh(mesh: Mesh, to: string): Buffer {
    if (to === 'obj') return toObj(mesh);
    if (to === 'stl') return toStl(mesh);
    return toPly(mesh);
}

registerConverter({
    id: 'mesh',
    from: MESH_IN,
    to: MESH_OUT,
    run: async (input, from, to) => writeMesh(parseMesh(input, from), to),
});
