/** Migrations are TypeScript string constants so they are embedded in the compiled binary. Append only; never edit an applied one. */
export interface Migration {
  id: number;
  name: string;
  sql: string;
}

const M001_SETTINGS = `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const migrations: Migration[] = [{ id: 1, name: "settings", sql: M001_SETTINGS }];
