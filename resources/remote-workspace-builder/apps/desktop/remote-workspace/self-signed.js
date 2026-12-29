/**
 * vcore-workspace - minimal self-signed certificate generator (no dependencies).
 *
 * WHY
 * The EXE's HTTP API is the endpoint protection trigger when it is served over
 * PLAIN HTTP on a LAN IP: a network listener that spawns a shell (the terminal
 * PTY) over `http://<ip>:<port>/api/terminal/ws?...` reads as a reverse shell
 * (verified: Bitdefender "Network Attack Defense ... Attack.ReverseShell.1").
 * Serving the same server over TLS removes that signature - the same reason
 * OpenChamber puts its terminal behind TLS / an SSH tunnel instead of a
 * plaintext LAN socket.
 *
 * Node has no built-in certificate creation API, and the EXE is zero-dependency,
 * so this module encodes the small slice of X.509 that a TLS server needs:
 *
 *   Certificate ::= SEQUENCE { tbsCertificate, AlgorithmIdentifier, BIT STRING }
 *
 * It makes an ECDSA P-256 (prime256v1) key + a v3 certificate with a
 * subjectAltName covering localhost, the machine hostname and every LAN IP, so
 * the API can reach it by whichever address the user configured. The API accepts
 * the self-signed leaf (`rejectUnauthorized: false` on the EXE connection only);
 * the bearer token is what actually authenticates.
 */
'use strict';

const crypto = require('crypto');
const net = require('net');

// ── DER primitives ────────────────────────────────────────────────────────

/** DER length octets. */
function derLen(n) {
    if (n < 0x80) return Buffer.from([n]);
    const bytes = [];
    let v = n;
    while (v > 0) { bytes.unshift(v & 0xff); v >>>= 8; }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** Tag-Length-Value. */
function tlv(tag, content) {
    return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const setOf = (...parts) => tlv(0x31, Buffer.concat(parts));
const utf8 = (s) => tlv(0x0c, Buffer.from(String(s), 'utf8'));
const bitString = (content) => tlv(0x03, content);
const octetString = (buf) => tlv(0x04, buf);
const explicit = (n, content) => tlv(0xa0 | n, content);

/** Positive INTEGER from bytes (prepend 0x00 when the high bit is set). */
function integerFromBytes(bytes) {
    const b = Buffer.from(bytes);
    return tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), b]) : b);
}

/** OBJECT IDENTIFIER from dotted string. */
function oid(dotted) {
    const parts = dotted.split('.').map((p) => parseInt(p, 10));
    const bytes = [40 * parts[0] + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let v = parts[i];
        const enc = [v & 0x7f];
        v >>>= 7;
        while (v > 0) { enc.unshift(0x80 | (v & 0x7f)); v >>>= 7; }
        bytes.push(...enc);
    }
    return tlv(0x06, Buffer.from(bytes));
}

/**
 * X.509 Time.
 *
 * `UTCTime` (tag 0x17) encodes a 2-digit year and is only valid for 1950-2049;
 * `GeneralizedTime` (tag 0x18) carries a 4-digit year and is required outside
 * that range. Using UTCTime for a 2056 date would silently encode "56" and be
 * read as 1956 - so the encoding is chosen by the actual year.
 */
function time(date) {
    const p = (n, w) => String(n).padStart(w, '0');
    const y = date.getUTCFullYear();
    const md = p(date.getUTCMonth() + 1, 2) + p(date.getUTCDate(), 2)
        + p(date.getUTCHours(), 2) + p(date.getUTCMinutes(), 2) + p(date.getUTCSeconds(), 2) + 'Z';
    return y >= 1950 && y <= 2049
        ? tlv(0x17, Buffer.from(p(y % 100, 2) + md, 'ascii'))
        : tlv(0x18, Buffer.from(p(y, 4) + md, 'ascii'));
}

/** Name ::= SEQUENCE OF RDN; RDN ::= SET OF AttributeTypeAndValue. */
function name(commonName) {
    return seq(setOf(seq(oid('2.5.4.3'), utf8(commonName))));
}

// ── X.509 ─────────────────────────────────────────────────────────────────

const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const OID_SAN = '2.5.29.17';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_KEY_USAGE = '2.5.29.15';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

/** IPv4 string -> 4-byte buffer, or null when it is not a plain v4 address. */
function ipv4ToBytes(ip) {
    if (!net.isIPv4(ip)) return null;
    const parts = String(ip).split('.').map((p) => Number(p));
    return Buffer.from(parts);
}

/** AlgorithmIdentifier for ecdsa-with-SHA256 (no parameters). */
function algEcdsaSha256() {
    return seq(oid(OID_ECDSA_SHA256));
}

/** One X.509 Extension. */
function extension(id, value, critical) {
    const parts = [oid(id)];
    if (critical) parts.push(tlv(0x01, Buffer.from([0xff])));
    parts.push(octetString(value));
    return seq(...parts);
}

/** GeneralNames: dNSName ([2]) and iPAddress ([7]) entries. */
function subjectAltName(dnsNames, ipAddresses) {
    const names = [];
    const seenDns = new Set();
    for (const d of dnsNames) {
        const v = String(d || '').trim();
        if (!v || seenDns.has(v.toLowerCase())) continue;
        seenDns.add(v.toLowerCase());
        names.push(tlv(0x82, Buffer.from(v, 'ascii')));
    }
    const seenIp = new Set();
    for (const ip of ipAddresses) {
        const v = String(ip || '').trim();
        const bytes = ipv4ToBytes(v);
        if (!bytes || seenIp.has(v)) continue;
        seenIp.add(v);
        names.push(tlv(0x87, bytes));
    }
    return seq(...names);
}

/**
 * Generate a self-signed certificate.
 *
 * @param {{ dnsNames?: string[], ipAddresses?: string[], commonName?: string, days?: number }} opts
 * @returns {{ key: string, cert: string }} PEM key (PKCS#8) + PEM certificate.
 */
function generateSelfSigned(opts = {}) {
    const dnsNames = opts.dnsNames ?? ['localhost'];
    const ipAddresses = opts.ipAddresses ?? ['127.0.0.1'];
    const commonName = String(opts.commonName || dnsNames[0] || 'vcore-workspace');
    // 30 years by default. Validity is not the security boundary here (the
    // bearer token is), and the server also auto-regenerates the cert when it
    // is within 30 days of expiring, so a long life only avoids churn. Any
    // `days` works - the encoding switches to GeneralizedTime past 2049.
    const days = Number(opts.days) > 0 ? Number(opts.days) : 10950;

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' });

    const serial = crypto.randomBytes(16);
    // Keep it a positive integer AND free of a leading zero byte. A 0x00 first
    // byte is not a negative number, it is a NON-MINIMAL DER integer (the padding
    // rules only allow one 0x00, and only to clear the sign bit) - strict parsers
    // reject the whole certificate with `INVALID_INTEGER` / `illegal padding` at
    // `setCerts`, which crashed the main process on ~1 of every 128 machines.
    serial[0] = (serial[0] & 0x7f) || 1;
    const notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const notAfter = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const extensions = seq(
        // keyUsage: digitalSignature | keyEncipherment
        extension(OID_KEY_USAGE, bitString(Buffer.from([0x00, 0xa0])), true),
        // extKeyUsage: serverAuth
        extension(OID_EXT_KEY_USAGE, seq(oid(OID_SERVER_AUTH)), false),
        // basicConstraints: CA = false (empty SEQUENCE)
        extension(OID_BASIC_CONSTRAINTS, seq(), true),
        // subjectAltName
        extension(OID_SAN, subjectAltName(dnsNames, ipAddresses), false),
    );

    const tbs = seq(
        explicit(0, integerFromBytes(Buffer.from([0x02]))), // version v3
        integerFromBytes(serial),
        algEcdsaSha256(),
        name(commonName),      // issuer
        seq(time(notBefore), time(notAfter)),
        name(commonName),      // subject
        spki,                  // subjectPublicKeyInfo
        explicit(3, extensions),
    );

    const signature = crypto.sign('sha256', tbs, privateKey);
    const certDer = seq(tbs, algEcdsaSha256(), bitString(Buffer.concat([Buffer.from([0x00]), signature])));

    const pem = (label, der) => '-----BEGIN ' + label + '-----\n'
        + der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')
        + '\n-----END ' + label + '-----\n';

    return {
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        cert: pem('CERTIFICATE', certDer),
    };
}

module.exports = { generateSelfSigned };
