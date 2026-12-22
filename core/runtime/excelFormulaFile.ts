/**
 * How a formula a person would type is stored in an .xlsx file. Excel keeps functions added after 2007 under a prefix, the names
 * inside LET and LAMBDA under another, and marks formulas that can give several cells. Without that the cell shows #NAME?, or
 * only the first value. Both lists are what Excel 16 itself wrote for each function (2026-12-22), not taken from memory.
 */

/** Functions Excel stores with a prefix. Left out, so reported and not guessed: functions the Excel used for the list did not
 * know (GROUPBY, PIVOTBY, PERCENTOF, TRIMRANGE, REGEX...), and those that contact a server (WEBSERVICE, IMAGE, STOCKHISTORY...). */
const PREFIXED = new Set(`ACOT ACOTH AGGREGATE ARABIC ARRAYTOTEXT BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR
BITRSHIFT BITXOR BYCOL BYROW CEILING.MATH CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA
CONCAT CONFIDENCE.NORM CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL DROP ENCODEURL ERF.PRECISE ERFC.PRECISE EXPAND
EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FILTER FILTERXML FLOOR.MATH FLOOR.PRECISE FORECAST.ETS FORECAST.ETS.CONFINT
FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR FORMULATEXT GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAUSS HSTACK HYPGEOM.DIST IFNA
IFS IMCOSH IMCOT IMCSC IMCSCH IMSEC IMSECH IMSINH IMTAN ISFORMULA ISOMITTED ISOWEEKNUM LAMBDA LET LOGNORM.DIST LOGNORM.INV MAKEARRAY MAP MAXIFS
MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC
PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI POISSON.DIST QUARTILE.EXC QUARTILE.INC RANDARRAY RANK.AVG RANK.EQ REDUCE RRI SCAN SEC SECH SEQUENCE
SHEET SHEETS SKEW.P SORT SORTBY STDEV.P STDEV.S SWITCH T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TAKE TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT
TOCOL TOROW UNICHAR UNICODE UNIQUE VALUETOTEXT VAR.P VAR.S VSTACK WEIBULL.DIST WRAPCOLS WRAPROWS XLOOKUP XMATCH XOR Z.TEST`.split(/\s+/));
/** Two of them have a second prefix. */
const WORKSHEET = new Set(['FILTER', 'SORT']);
/** Functions stored under their own name. */
const PLAIN = new Set(`ABS ACCRINT ACCRINTM ACOS ACOSH ADDRESS AMORDEGRC AMORLINC AND AREAS ASC ASIN ASINH ATAN ATAN2 ATANH AVEDEV AVERAGE AVERAGEA AVERAGEIF
AVERAGEIFS BAHTTEXT BESSELI BESSELJ BESSELK BESSELY BETADIST BETAINV BIN2DEC BIN2HEX BIN2OCT BINOMDIST CEILING CELL CHAR CHIDIST CHIINV CHITEST CHOOSE
CLEAN CODE COLUMN COLUMNS COMBIN COMPLEX CONCATENATE CONFIDENCE CONVERT CORREL COS COSH COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS COUPDAYBS COUPDAYS
COUPDAYSNC COUPNCD COUPNUM COUPPCD COVAR CRITBINOM CUMIPMT CUMPRINC DATE DATEDIF DATEVALUE DAVERAGE DAY DAYS360 DB DBCS DCOUNT DCOUNTA DDB DEC2BIN
DEC2HEX DEC2OCT DEGREES DELTA DEVSQ DGET DISC DMAX DMIN DOLLAR DOLLARDE DOLLARFR DPRODUCT DSTDEV DSTDEVP DSUM DURATION DVAR DVARP ECMA.CEILING EDATE
EFFECT EOMONTH ERF ERFC ERROR.TYPE EVEN EXACT EXP EXPONDIST FACT FACTDOUBLE FALSE FDIST FIND FINDB FINV FISHER FISHERINV FIXED FLOOR FORECAST FREQUENCY
FTEST FV FVSCHEDULE GAMMADIST GAMMAINV GAMMALN GCD GEOMEAN GESTEP GETPIVOTDATA GROWTH HARMEAN HEX2BIN HEX2DEC HEX2OCT HLOOKUP HOUR HYPERLINK
HYPGEOMDIST IF IFERROR IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMDIV IMEXP IMLN IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSIN IMSQRT IMSUB IMSUM
INDEX INDIRECT INFO INT INTERCEPT INTRATE IPMT IRR ISBLANK ISERR ISERROR ISEVEN ISLOGICAL ISNA ISNONTEXT ISNUMBER ISO.CEILING ISODD ISPMT ISREF ISTEXT
KURT LARGE LCM LEFT LEFTB LEN LENB LINEST LN LOG LOG10 LOGEST LOGINV LOGNORMDIST LOOKUP LOWER MATCH MAX MAXA MDETERM MDURATION MEDIAN MID MIDB MIN MINA
MINUTE MINVERSE MIRR MMULT MOD MODE MONTH MROUND MULTINOMIAL N NA NEGBINOMDIST NETWORKDAYS NETWORKDAYS.INTL NOMINAL NORMDIST NORMINV NORMSDIST NORMSINV
NOT NOW NPER NPV OCT2BIN OCT2DEC OCT2HEX ODD ODDFPRICE ODDFYIELD ODDLPRICE ODDLYIELD OFFSET OR PEARSON PERCENTILE PERCENTRANK PERMUT PHONETIC PI PMT
POISSON POWER PPMT PRICE PRICEDISC PRICEMAT PROB PRODUCT PROPER PV QUARTILE QUOTIENT RADIANS RAND RANDBETWEEN RANK RATE RECEIVED REPLACE REPLACEB REPT
RIGHT RIGHTB ROMAN ROUND ROUNDDOWN ROUNDUP ROW ROWS RSQ SEARCH SEARCHB SECOND SERIESSUM SIGN SIN SINH SKEW SLN SLOPE SMALL SQRT SQRTPI STANDARDIZE STDEV
STDEVA STDEVP STDEVPA STEYX SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 SYD T TAN TANH TBILLEQ TBILLPRICE TBILLYIELD
TDIST TEXT TIME TIMEVALUE TINV TODAY TRANSPOSE TREND TRIM TRIMMEAN TRUE TRUNC TTEST TYPE UPPER VALUE VAR VARA VARP VARPA VDB VLOOKUP WEEKDAY WEEKNUM
WEIBULL WORKDAY WORKDAY.INTL XIRR XNPV YEAR YEARFRAC YIELD YIELDDISC YIELDMAT ZTEST`.split(/\s+/));
/** Functions that can fill several cells. */
const SEVERAL = new Set(`BYCOL BYROW CHOOSECOLS CHOOSEROWS DROP EXPAND FILTER FREQUENCY GROWTH HSTACK LAMBDA LET LINEST LOGEST MAKEARRAY MAP MINVERSE MMULT MODE.MULT MUNIT
RANDARRAY REDUCE SCAN SEQUENCE SORT SORTBY TAKE TEXTSPLIT TOCOL TOROW TRANSPOSE TREND UNIQUE VSTACK WRAPCOLS WRAPROWS XLOOKUP`.split(/\s+/));

/** Whether a whole range is what this argument takes (counted from 0): such a formula gives one value and needs no mark. */
const every = () => true; const only = (...at: number[]) => (i: number) => at.includes(i);
const TAKES_RANGE: Record<string, (i: number) => boolean> = {
  SUM: every, AVERAGE: every, MIN: every, MAX: every, COUNT: every, COUNTA: every, PRODUCT: every, MEDIAN: every, COUNTBLANK: every, SUMPRODUCT: every, CONCAT: every,
  LARGE: only(0), SMALL: only(0), RANK: only(1), VLOOKUP: only(1), HLOOKUP: only(1), MATCH: only(1), SUMIF: only(0, 2), AVERAGEIF: only(0, 2), COUNTIF: only(0),
  SUMIFS: (i) => i === 0 || i % 2 === 1, AVERAGEIFS: (i) => i === 0 || i % 2 === 1, MAXIFS: (i) => i === 0 || i % 2 === 1, MINIFS: (i) => i === 0 || i % 2 === 1, COUNTIFS: (i) => i % 2 === 0,
};

export interface FileFormula {
  /** The formula as the file holds it, without "=". */
  text: string;
  /** It is worked out over whole ranges (Excel's dynamic arrays), so the cell gets Excel's mark for that. */
  dynamic: boolean;
  /** It can fill cells next to its own. */
  several: boolean;
  /** Functions and names Pandesh does not know, as written. They are stored as they are. */
  unknown: string[];
}

const REF = String.raw`\$?[A-Z]{1,3}\$?\d{1,7}`;
const TOKEN = new RegExp([
  String.raw`(?<text>"(?:[^"]|"")*")`,
  String.raw`(?<ref>(?:'(?:[^']|'')+'!|[\p{L}_][\p{L}\d_.]*!)?(?:${REF}:${REF}|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d{1,7}:\$?\d{1,7}|${REF})(?![\p{L}\d_.(!]))`,
  String.raw`(?<error>#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!))`,
  String.raw`(?<number>\d+(?:\.\d*)?(?:E[+-]?\d+)?|\.\d+)`,
  String.raw`(?<optional>\[\s*[\p{L}_][\p{L}\d_.]*\s*\])`,
  String.raw`(?<name>[\p{L}_\\][\p{L}\d_.]*)`,
  String.raw`(?<space>\s+)`, String.raw`(?<other>[\s\S])`,
].join('|'), 'giu');

/** Brings a formula into the form the file needs. Returns the reason when it cannot be stored as written. */
export function fileFormula(formula: string): FileFormula | { problem: string } {
  const tokens = [...String(formula ?? '').replace(/^\s*=/, '').matchAll(TOKEN)].map((m) => {
    const [kind, value] = Object.entries(m.groups!).find(([, v]) => v !== undefined)!;
    return { kind, value: value as string };
  });
  const solid = (from: number, step: 1 | -1) => { let i = from + step; while (tokens[i]?.kind === 'space') i += step; return tokens[i]; };
  const frames: Array<{ fn: string; arg: number; names: Set<string> }> = [];
  const unknown = new Set<string>(); let dynamic = false; let several = false; let out = '';
  const local = (name: string) => frames.some((f) => f.names.has(name.toUpperCase()));
  for (let i = 0; i < tokens.length; i += 1) {
    const { kind, value } = tokens[i]; const before = solid(i, -1); const after = solid(i, 1); const top = frames[frames.length - 1];
    const startsArg = before?.value === '(' || before?.value === ',';
    if (kind === 'ref') {
      if (tokens[i + 1]?.value === '#') { out += `_xlfn.ANCHORARRAY(${value})`; dynamic = true; i += 1; continue; }
      if (value.replace(/'(?:[^']|'')+'!/, '').includes(':')) {
        const alone = (!before || startsArg) && (!after || after.value === ')' || after.value === ',');
        if (!alone || !top || !TAKES_RANGE[top.fn]?.(top.arg)) dynamic = true;
      }
      out += value;
    } else if (kind === 'name') {
      const name = value.replace(/^(?:_xl(?:fn|ws|pm|op)\.)+/i, ''); const upper = name.toUpperCase(); const call = after?.value === '(';
      const declares = startsArg && after?.value === ',' && (top?.fn === 'LAMBDA' || (top?.fn === 'LET' && top.arg % 2 === 0));
      if (declares) top!.names.add(upper);
      if (declares || local(name)) out += `_xlpm.${name}`;
      else if (call) {
        if (SEVERAL.has(upper)) { dynamic = true; several = true; }
        if (PREFIXED.has(upper)) out += `_xlfn.${WORKSHEET.has(upper) ? '_xlws.' : ''}${upper}`;
        else { if (!PLAIN.has(upper)) unknown.add(name); out += PLAIN.has(upper) ? upper : name; }
      } else { if (!/^(?:TRUE|FALSE)$/i.test(name)) unknown.add(name); out += name; }
    } else if (kind === 'optional' && top?.fn === 'LAMBDA' && startsArg && after?.value === ',') {
      const name = value.slice(1, -1).trim(); top.names.add(name.toUpperCase()); out += `_xlop.${name}`;
    } else {
      if (value === '@') return { problem: 'uses "@", which Pandesh cannot store; write the formula without it' };
      if (value === '{') dynamic = true;
      if (value === '(') { const fn = before?.kind === 'name' && tokens[i - 1] === before ? before.value.replace(/^(?:_xl(?:fn|ws)\.)+/i, '').toUpperCase() : ''; frames.push({ fn, arg: 0, names: new Set() }); }
      else if (value === ')') frames.pop();
      else if (value === ',' && top) top.arg += 1;
      out += value;
    }
  }
  return { text: out, dynamic, several, unknown: [...unknown] };
}

const METADATA = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>';
interface Zip { files: Record<string, unknown>; file(name: string): { async(type: 'string'): Promise<string> } | null; file(name: string, data: string): unknown }

/** Turns the array formulas of a workbook Pandesh has just written into dynamic ones (the "cm" mark Excel itself writes). */
export async function markDynamicFormulas(zip: Zip): Promise<void> {
  let marked = false;
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n))) {
    const xml = await zip.file(name)!.async('string');
    const next = xml.replace(/<c (r="[A-Z]+\d+"[^>]*)>(<f t="array")/g, '<c $1 cm="1">$2');
    if (next !== xml) { zip.file(name, next); marked = true; }
  }
  if (!marked) return;
  const add = async (name: string, closing: string, part: string) => zip.file(name, (await zip.file(name)!.async('string')).replace(closing, `${part}${closing}`));
  zip.file('xl/metadata.xml', METADATA);
  await add('[Content_Types].xml', '</Types>', '<Override PartName="/xl/metadata.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"/>');
  await add('xl/_rels/workbook.xml.rels', '</Relationships>', '<Relationship Id="rIdDynamic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata" Target="metadata.xml"/>');
}
