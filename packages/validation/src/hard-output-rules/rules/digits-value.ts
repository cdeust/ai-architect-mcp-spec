import { asciiDigits } from "./minute-digits.js";

/**
 * The value of a number written in digits, as a string. A separator followed
 * by exactly three digits, when every separator is the same character and is
 * followed by three digits, groups thousands: `1,000`, `1,000,000`,
 * `1.000.000`. With two kinds of separator, the last one is the decimal mark
 * (`1,000.5`, `1.000,5`). Any other separator is the decimal mark (`1,5`,
 * `1.5`, `2.25`). A group of thousands never follows a leading `0`, so
 * `0,250` and `0,001` read as decimals (0.25, 0.001), and a form with two
 * kinds of separator after a leading `0` (`0,250.5`, `0.250,5`), whose first
 * separator could only group thousands, does not read as a number. A form
 * that does not read as a number (`1.2.3`) is its own value, its separators
 * and digits as written once each digit is in ASCII, so two such forms read
 * as equal exactly when they are identical once their digits are in ASCII
 * (`１.２.３`, `1.2.3`). `1,500` stays
 * 1500: it may be a French 1.5, which the statement's language does not settle.
 * The decimal digits of any script are read as their ASCII digits first, so
 * `３０`, `٣٠` and `30` have one value, 30, and a form that does not read as
 * a number is its value in ASCII digits (`１.２.３` and `1.2.3` are one value).
 * source: review 1 of #318, note 1 (only the first comma was replaced, so
 * `1,000` read as 1 and `1,000,000` as NaN, equal to any other NaN); review 1
 * of #319, note 2 (`0,250` read as 250); review 1 of #320, note 1 (`0,250.5`
 * read as 250.5); review 1 of #332, note 1 (`２h３０` against `2h30` was
 * reported: `Number` reads only ASCII digits, so `３０` was its own value);
 * review 1 of #333, note 1 (this docstring still said that two different
 * forms that do not read as a number never read as equal); review 1 of #334,
 * note 1 (it said they are equal only when they differ by the script of
 * their digits, leaving out two identical forms).
 */
export function digitsValue(spelling: string): string {
  const token = asciiDigits(spelling);
  const separators = token.match(/[.,]/gu) ?? [];
  const groups = token.split(/[.,]/u);
  const kinds = new Set(separators);
  const leadingZero = groups[0]!.startsWith("0");
  let normalized: string;
  if (kinds.size === 2) {
    if (leadingZero) return token;
    const decimal = separators[separators.length - 1]!;
    const at = token.lastIndexOf(decimal);
    normalized = `${token.slice(0, at).replace(/[.,]/gu, "")}.${token.slice(at + 1)}`;
  } else if (separators.length > 0 && !leadingZero && groups.slice(1).every((g) => g.length === 3) && (separators.length > 1 || separators[0] === ",")) {
    normalized = groups.join("");
  } else if (separators.length === 1) {
    normalized = groups.join(".");
  } else {
    normalized = token;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? String(value) : token;
}
