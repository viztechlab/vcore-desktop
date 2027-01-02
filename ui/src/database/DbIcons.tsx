import type { Kind } from './model';

/**
 * Crisp inline brand-styled SVG icons for every Database Studio engine preset.
 * Renders offline at any size (13px in comboboxes/footers, 22px in connection cards).
 */
export function DbEngineIcon({
  engine,
  kind,
  size = 20,
}: {
  engine?: string;
  kind?: Kind;
  size?: number;
}) {
  const key = (engine || kind || 'sqlite').toLowerCase();

  // SQLite - iconic blue quill/feather on rounded database card
  if (key.includes('sqlite') || key === 'local') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#0F80CC" />
        <path
          d="M17.4 5.6c-2.6.9-5.3 3.4-7.2 6.8-1.1 2-1.8 4-2.1 5.7-.1.4.3.7.6.4 1.2-1.1 2.7-2.2 4.3-2.9l-1.4-1.1 2.8-.8-1.1-1.1c2.1-1.4 3.8-3.6 4.7-6.3.1-.5-.2-.9-.6-.7z"
          fill="#FFFFFF"
        />
        <path d="M7.5 18.8c1.1-3.2 3.8-7.4 8.2-11" stroke="#7DD3FC" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    );
  }

  // PostgreSQL - iconic Slonik elephant silhouette in PostgreSQL blue
  if (key === 'postgresql' || key === 'postgres') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#336791" />
        <path
          d="M16.2 7.2c-1.1-.8-2.6-.9-3.9-.4-.4-.2-1-.3-1.6-.2-1.6.2-3 1.4-3.3 3.1-.3 1.5.2 3.1 1.1 4.1.6.7 1.3 1.2 1.6 2 .2.6.1 1.4.6 1.8.5.4 1.3.4 1.8-.1.4-.4.5-1.1.5-1.8 0-.4.2-.7.6-.7.8 0 1.6-.2 2.2-.8 1-.9 1.6-2.4 1.7-3.9.1-1.2-.4-2.4-1.3-3.1z"
          fill="#FFFFFF"
        />
        <circle cx="10.4" cy="10.2" r="0.9" fill="#336791" />
        <path d="M13.3 11.4c.5 1.3.4 3.1.2 4.6" stroke="#336791" strokeWidth="1.15" strokeLinecap="round" />
      </svg>
    );
  }

  // MySQL - leaping Sakila dolphin mark in teal + amber accent
  if (key === 'mysql') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#00758F" />
        <path
          d="M6.2 16.4c1.2-.4 2.1-1.3 2.5-2.6.5-1.8 1.5-3.9 3.6-4.9 1.3-.6 2.9-.7 4.2-.1.7.3 1.2.9 1.4 1.6-.9-.2-1.7-.1-2.4.4.6.5.9 1.3.8 2.1-.6-.8-1.5-1.2-2.4-1.1-1.4.1-2.4 1.2-3 2.4-.7 1.4-1.6 2.8-3.4 3.1-.6.1-1.1 0-1.3-.9z"
          fill="#FFFFFF"
        />
        <circle cx="14.5" cy="9.9" r="0.7" fill="#F29111" />
        <path d="M6.5 17.5h11" stroke="#F29111" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }

  // SQL Server - crimson red stacked database cylinder with badge accent
  if (key === 'sql server' || key === 'sqlserver') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#CC2927" />
        <ellipse cx="12" cy="7.5" rx="5.5" ry="2.2" fill="#FFFFFF" />
        <path
          d="M6.5 7.5v3.6c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2V7.5"
          stroke="#FFFFFF"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M6.5 11.4v4.1c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2v-4.1"
          stroke="#FFFFFF"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // MariaDB - sea-lion wave silhouette in deep marine blue + warm sand accent
  if (key.includes('mariadb')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#003545" />
        <path
          d="M5.5 15.8c2.2-.3 3.9-1.7 5-3.8.8-1.6 1.8-3.4 3.6-4.1 1.1-.4 2.3-.2 3 .4.3.3.5.7.2 1-.5.4-1.2.4-1.8.8-.7.5-.8 1.5-1 2.4-.4 1.6-1.3 3-2.8 3.6-1.5.6-3.7.7-6.2-.3z"
          fill="#FFFFFF"
        />
        <path d="M5.8 17.6c3-.9 7.8-.9 12.4 0" stroke="#C0765A" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  // CockroachDB - official purple winged emblem (matching VCORE mcp-icons)
  if (key.includes('cockroach')) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect x="4" y="4" width="56" height="56" rx="14" fill="#6933FF" />
        <g transform="translate(16 16) scale(1.3333)">
          <path
            d="M17.645 16.155a13.013 13.013 0 0 0-4.479-13.287 11.617 11.617 0 0 1 5.815-1.546c.774 0 1.545.075 2.304.226l.32-1.282A13.092 13.092 0 0 0 18.98 0 12.93 12.93 0 0 0 12 2.03 12.933 12.933 0 0 0 5.021 0C4.139 0 3.26.089 2.396.266l.319 1.282a11.83 11.83 0 0 1 2.306-.226 11.64 11.64 0 0 1 5.817 1.544 13.01 13.01 0 0 0 .792 20.877l.375.257.373-.257c2.624-1.801 4.5-4.5 5.27-7.588zm-6.305 5.7A11.687 11.687 0 0 1 7.825 9.519a13.08 13.08 0 0 0 2.457 2.977 3.202 3.202 0 0 1 1.058 2.383zm.661-9.657a11.717 11.717 0 0 1-2.343-2.315 3.23 3.23 0 0 1 0-3.912 11.67 11.67 0 0 1 2.347-2.333c.9.671 1.697 1.468 2.37 2.366a3.197 3.197 0 0 1 0 3.832 11.816 11.816 0 0 1-2.374 2.362zm.659 9.657v-6.976a3.202 3.202 0 0 1 1.06-2.383 13.026 13.026 0 0 0 2.455-2.977 11.694 11.694 0 0 1-3.515 12.336Z"
            fill="#FFFFFF"
          />
        </g>
      </svg>
    );
  }

  // TiDB - crimson hexagon with bold Ti geometric mark
  if (key.includes('tidb')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2.2 20.5 7v10L12 21.8 3.5 17V7L12 2.2z" fill="#E30C34" />
        <path d="M7.5 8.5h5.2v1.8h-1.8v6.2H9.1v-6.2H7.5V8.5zm6.8 0h1.8v1.7h-1.8V8.5zm0 2.8h1.8v5.2h-1.8v-5.2z" fill="#FFFFFF" />
      </svg>
    );
  }

  // Amazon Redshift - AWS violet 3-column warehouse prism
  if (key.includes('redshift')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#7C3AED" />
        <path d="M12 5.2 17.5 7.4v9.2L12 18.8l-5.5-2.2V7.4L12 5.2z" stroke="#FFFFFF" strokeWidth="1.4" />
        <path d="M10.2 6.2v11.6M13.8 6.2v11.6" stroke="#DDD6FE" strokeWidth="1.4" />
      </svg>
    );
  }

  // YugabyteDB - energetic orange & cobalt Y-node cube
  if (key.includes('yugabyte')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#FF6E42" />
        <path d="M7.2 7.5 12 12.6l4.8-5.1M12 12.6v5.2" stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="16.4" r="1.4" fill="#1E3A8A" />
      </svg>
    );
  }

  // Azure SQL - official Azure A-chevron + database accent in Azure blue
  if (key.includes('azure')) {
    return (
      <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="36" height="36" rx="9" fill="#0078D4" />
        <path
          d="M21.68 8.5L11.3 29.68L5.5 29.6L12.6 15.8L21.68 8.5ZM22.8 10.2L34.5 31.4H12.2L26.1 28.9L18.9 20.4L22.8 10.2Z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  // Aurora PostgreSQL - AWS Aurora indigo/sky arch + cylinder
  if (key.includes('aurora') && key.includes('post')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#3B48CC" />
        <path d="M5.5 15.2c1.8-4.8 4.4-7.4 6.5-7.4s4.7 2.6 6.5 7.4" stroke="#93C5FD" strokeWidth="1.6" strokeLinecap="round" />
        <ellipse cx="12" cy="14.2" rx="4.4" ry="1.6" fill="#FFFFFF" />
        <path d="M7.6 14.2v2.4c0 .9 2 1.6 4.4 1.6s4.4-.7 4.4-1.6v-2.4" stroke="#FFFFFF" strokeWidth="1.3" />
      </svg>
    );
  }

  // Aurora MySQL - AWS Aurora indigo/amber arch + cylinder
  if (key.includes('aurora')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#2E3A99" />
        <path d="M5.5 15.2c1.8-4.8 4.4-7.4 6.5-7.4s4.7 2.6 6.5 7.4" stroke="#FBBF24" strokeWidth="1.6" strokeLinecap="round" />
        <ellipse cx="12" cy="14.2" rx="4.4" ry="1.6" fill="#FFFFFF" />
        <path d="M7.6 14.2v2.4c0 .9 2 1.6 4.4 1.6s4.4-.7 4.4-1.6v-2.4" stroke="#FFFFFF" strokeWidth="1.3" />
      </svg>
    );
  }

  // Neon - signature electric emerald geometric N cutout
  if (key.includes('neon')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#0B1315" stroke="#00E599" strokeWidth="1.4" />
        <path
          d="M7.2 17V7.4c0-.5.6-.8 1-.4l5.2 5.4V7.2c0-.3.2-.5.5-.5h2.4c.3 0 .5.2.5.5v9.4c0 .5-.6.8-1 .4l-5.2-5.4v5.4c0 .3-.2.5-.5.5H7.7c-.3 0-.5-.2-.5-.5z"
          fill="#00E599"
        />
      </svg>
    );
  }

  // Supabase - official emerald lightning bolt (matching VCORE mcp-icons)
  if (key.includes('supabase')) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect x="4" y="4" width="56" height="56" rx="14" fill="#3FCF8E" />
        <g transform="translate(16 16) scale(1.3333)">
          <path
            d="M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z"
            fill="#0A0A0A"
          />
        </g>
      </svg>
    );
  }

  // SingleStore - vibrant violet S-ribbon concentric mark
  if (key.includes('singlestore')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#9333EA" />
        <path
          d="M15.8 8.3c-.9-.9-2.2-1.4-3.8-1.4-2.3 0-3.8 1.1-3.8 2.6 0 1.4 1.1 2.2 3.3 2.5l1.3.2c1.4.2 2 .7 2 1.4 0 .9-1 1.5-2.6 1.5-1.3 0-2.5-.5-3.3-1.3"
          stroke="#FFFFFF"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <circle cx="16.2" cy="15.8" r="1.3" fill="#E9D5FF" />
      </svg>
    );
  }

  // Microsoft Access - maroon Office Access tile with database cylinder + white "A"
  if (key.includes('access')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#A4373A" />
        <ellipse cx="14.2" cy="7.4" rx="4.2" ry="1.8" fill="#F8B4B4" opacity="0.9" />
        <path
          d="M10 7.4v9.2c0 1 1.9 1.8 4.2 1.8s4.2-.8 4.2-1.8V7.4"
          stroke="#F8B4B4"
          strokeWidth="1.2"
          opacity="0.7"
        />
        <rect x="4.4" y="6.8" width="9.2" height="10.4" rx="2" fill="#822225" />
        <path
          d="M6.8 14.9 8.6 9.3h1.1l1.8 5.6h-1.2l-.35-1.25H8.35L8 14.9H6.8Zm1.85-2.2h1.02l-.5-1.85h-.03l-.49 1.85Z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  // ODBC - universal bridge connector nodes
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="5" fill="#334155" />
      <circle cx="12" cy="7.5" r="2.2" fill="#38BDF8" />
      <circle cx="7.5" cy="16" r="2.1" fill="#FFFFFF" />
      <circle cx="16.5" cy="16" r="2.1" fill="#FFFFFF" />
      <path d="M12 9.7v2.4m0 0-3.4 2.3m3.4-2.3 3.4 2.3" stroke="#94A3B8" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
