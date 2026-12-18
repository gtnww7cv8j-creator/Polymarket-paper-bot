/**
 * Google Sheets: pulls the paper bot's bets into "Sheet1" and refreshes it every minute.
 * Setup (one time): Extensions > Apps Script, paste this file, Save, then run `setup` once and
 * allow it to access your spreadsheet and the internet. Paper money only; it reads public data.
 */
const BETS_URL = "https://raw.githubusercontent.com/gtnww7cv8j-creator/Polymarket-paper-bot/main/data/bets.csv";
const SHEET_NAME = "Sheet1";

function refreshBets() {
  const res = UrlFetchApp.fetch(BETS_URL + "?t=" + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return;
  const rows = Utilities.parseCsv(res.getContentText());
  const width = Math.max(...rows.map((r) => r.length));
  const grid = rows.map((r) => r.concat(Array(width - r.length).fill("")).map((v, i) =>
    i >= 5 && i <= 8 && v !== "" && !isNaN(Number(v)) ? Number(v) : v));
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME) || SpreadsheetApp.getActive().insertSheet(SHEET_NAME);
  sheet.clearContents();
  sheet.getRange(1, 1, grid.length, width).setValues(grid);
  sheet.getRange(1, 1, 1, width).setFontWeight("bold");
  sheet.setFrozenRows(1);
  sheet.getRange(2, 6, grid.length, 4).setNumberFormat("$#,##0.00");
  const totalRow = rows.findIndex((r) => r[0] === "TOTAL (all bets)") + 1;
  if (totalRow > 0) sheet.getRange(totalRow, 1, 3, width).setFontWeight("bold");
}

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("refreshBets").timeBased().everyMinutes(1).create();
  refreshBets();
}
