/** The model-facing description of `create_personal_app`: the whole catalog, in one place (core/shared/appSpec.ts validates it). */
export const PERSONAL_APP_DESCRIPTION = [
  'Create a small native app that opens in its own dark window: tables of typed rows, forms, stats and grouped totals. Use it for trackers',
  '(a family tournament with scores and standings, household expenses with totals per category, a reading list). It stores the data on this PC;',
  'it is NOT code: never write JS, HTML or shell here. Core makes the app id; you only describe the app.',
  'spec = { schema: 1, id: "lowercase_key", title, tables: { <key>: { label, columns: [Column] } }, views: [View] }. Keys match ^[a-z][a-z0-9_]{0,31}$; labels at most 80 characters.',
  'Limits: 8 tables, 20 columns per table, 12 views, 2000 rows per table. Unknown fields are refused.',
  'Column = { key, label, type: "text"|"number"|"date"|"bool"|"select", options?: [..] (select only), required?: true, ref?: { table, column } (value must exist in that table column, e.g. a fixture player), compute?: Expr }. A column with compute is read-only and calculated; it is text, number or date, with no required, ref or options.',
  'Expr (JSON, depth at most 6): {op:"col",key} | {op:"num",value} | {op:"text",value} | {op:"add"|"sub"|"mul"|"div",args:[Expr,Expr]} | {op:"if_gt"|"if_eq",a,b,then,else} (all four are Exprs; if_gt compares numbers; a missing number is never greater or equal) | {op:"concat",args:[Expr,..]}.',
  'View = {kind:"table",table,title?} (editable grid) | {kind:"form",table,title?} (add a row) | {kind:"stats",title?,items:[{label,table,metric:"count"|"sum"|"avg",column?,where?:{column,equals}}]} (sum and avg need a number column) | {kind:"aggregate",title?,table,groupBy:<column key, computed allowed>,metrics:[{label,metric,column?}],sort?:{by:<a metric label>,dir:"desc"|"asc"}} (rows with an empty group are skipped).',
  'Example, standings: table fixtures with player_a/player_b (ref players.name), score_a/score_b (number), computed winner = if_gt(score_a,score_b,col player_a, if_gt(score_b,score_a,col player_b,text "")); aggregate fixtures groupBy winner, metrics [{label:"Wins",metric:"count"}], sort by "Wins" desc. Editing a score recalculates the standings.',
  'data (optional) = { tableKey: [ { columnKey: value } ] } starting rows (dates as 2026-12-31, yes/no as true/false); leave computed columns out. On NOT DONE, read the listed errors, fix the spec and call again.',
].join(' ');
