import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { google } from 'googleapis';
import { loadWorkspaceEnvFile } from '@nth/db';
import { createLogger, loadEnv } from '@nth/shared';
import { extractGoogleSheetId } from '../commands/setup.js';
import { callWithBackoff } from '../services/sheets-sync.service.js';

const SMOKE_TAB_NAME = '_NTH_Smoke_Test';

function parseCliSheetArg(): string | undefined {
  const idx = process.argv.indexOf('--sheet');
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  const positional = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  return positional;
}

async function main(): Promise<void> {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  loadWorkspaceEnvFile(scriptDir);

  const env = loadEnv({
    ...process.env,
    DISCORD_TOKEN: process.env.DISCORD_TOKEN?.trim() || 'unused-for-sheets-smoke',
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID?.trim() || 'unused-for-sheets-smoke',
    DATABASE_URL:
      process.env.DATABASE_URL?.trim() || 'postgresql://unused:unused@localhost:5432/unused',
  });

  const log = createLogger('smoke-sheets', { level: env.LOG_LEVEL, writeToFile: false });

  const email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const privateKey = env.GOOGLE_PRIVATE_KEY?.trim();
  const rawSheetTarget = parseCliSheetArg() ?? env.GOOGLE_TEST_SHEET_ID?.trim();

  if (!email || !privateKey) {
    log.error(
      'Missing GOOGLE_SERVICE_ACCOUNT_EMAIL or GOOGLE_PRIVATE_KEY in .env',
    );
    process.exitCode = 1;
    return;
  }

  if (!rawSheetTarget) {
    log.error(
      'Missing GOOGLE_TEST_SHEET_ID in .env (or pass --sheet <spreadsheet_url_or_id>)',
    );
    process.exitCode = 1;
    return;
  }

  const spreadsheetId = extractGoogleSheetId(rawSheetTarget);
  if (!spreadsheetId) {
    log.error({ rawSheetTarget }, 'Invalid Google Spreadsheet ID or URL');
    process.exitCode = 1;
    return;
  }

  const startedAt = Date.now();
  const auth = new google.auth.JWT({
    email,
    key: privateKey.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const sheets = google.sheets({ version: 'v4', auth });

  const meta = await callWithBackoff(() =>
    sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'properties.title,sheets.properties(sheetId,title)',
    }),
  );

  const existingTitles = new Set(
    (meta.data.sheets ?? [])
      .map((s) => s.properties?.title)
      .filter((t): t is string => Boolean(t)),
  );

  if (!existingTitles.has(SMOKE_TAB_NAME)) {
    await callWithBackoff(() =>
      sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [
            {
              addSheet: {
                properties: {
                  title: SMOKE_TAB_NAME,
                  gridProperties: { frozenRowCount: 1 },
                },
              },
            },
          ],
        },
      }),
    );
  }

  const stamp = new Date().toISOString();
  await callWithBackoff(() =>
    sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: 'USER_ENTERED',
        data: [
          {
            range: `'${SMOKE_TAB_NAME}'!A1:D2`,
            values: [
              ['Service', 'Checked At (UTC)', 'Service Account', 'Status'],
              ['NTH Guild Bot Smoke Test', stamp, email, 'OK'],
            ],
          },
        ],
      },
    }),
  );

  const verify = await callWithBackoff(() =>
    sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${SMOKE_TAB_NAME}'!A2:D2`,
    }),
  );

  const readBack = verify.data.values?.[0] ?? [];
  if (readBack[1] !== stamp) {
    throw new Error(`Read-back mismatch from Google Sheets: ${JSON.stringify(readBack)}`);
  }

  log.info(
    {
      spreadsheetId,
      spreadsheetTitle: meta.data.properties?.title ?? null,
      tabName: SMOKE_TAB_NAME,
      latencyMs: Date.now() - startedAt,
    },
    'Google Sheets Service Account read/write verified',
  );
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[smoke:sheets] Failed: ${message}`);
  process.exitCode = 1;
});
