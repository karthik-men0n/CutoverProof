import type { JsonValue, TraceRecord, VerificationDiff } from "../types";
import { addDecimals, compareDecimals, decimal, isJsonArray, isJsonObject, pointer } from "./json";

function references(text: string): string[] {
  const ids = text.match(/(?<![\w-])(?:ORD|INV|TKT)-[a-z0-9_-]+/gi) ?? [];
  const emails = text.match(/(?<![\w.+%-])[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?![\w-])/gi) ?? [];
  const urls = (text.match(/(?<![\w-])(?:https?:\/\/|www\.)[^\s<>"'`“”‘’]+/gi) ?? []).map((url) => {
    let end = url.length;
    // Drop sentence punctuation and unmatched Markdown closing delimiters, not URL internals.
    while (/[.,;!]/.test(url[end - 1] ?? "")) end--;
    const pair = (close: string, open: string) =>
      url[end - 1] === close && url.slice(0, end).split(close).length > url.slice(0, end).split(open).length;
    while (pair(")", "(") || pair("]", "[") || pair("}", "{")) end--;
    return url.slice(0, end);
  });
  return [...new Set([...ids, ...emails, ...urls])];
}

function quotes(text: string): string[] {
  const spans = new Set<string>();
  for (const match of text.matchAll(/"([^"]+)"|“([^“”]+)”|‘([^‘’]+)’|(?<![\p{L}\p{N}])'([^']+)'(?![\p{L}\p{N}])|`([^`]+)`/gu)) {
    const span = match.slice(1).find((value) => value !== undefined);
    if (span?.trim()) spans.add(span);
  }
  return [...spans];
}

const lineArrays = ["items", "lineItems", "line_items"] as const;
const amountKeys = ["amount", "lineTotal", "line_total", "total"] as const;
const unitKeys = ["unitPrice", "unit_price"] as const;
const totalKeys = ["total", "subtotal", "sum", "totalAmount", "total_amount"] as const;
const countKeys = ["count", "itemCount", "item_count", "lineItemCount", "line_item_count"] as const;
const quantityKeys = ["totalQuantity", "total_quantity"] as const;
const quoteKeys = new Set(["quote", "quotedSpan", "quoted_span", "excerpt", "verbatimQuote", "verbatim_quote"]);

export function verifyGrounding(trace: TraceRecord, output: JsonValue | undefined): VerificationDiff[] {
  const diffs: VerificationDiff[] = [];
  const sources = [trace.groundingContext ?? "", ...trace.messages.map((message) => message.content)];
  const supported = new Set(sources.flatMap(references));
  const add = (code: VerificationDiff["code"], path: string, message: string) =>
    diffs.push({ tier: 3, code, path, message });
  const mismatch = (path: string) => add("LINE_ITEM_MISMATCH", path, "Line-item amount, sum, or count cannot be reconciled.");
  const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
  const number = (value: JsonValue | undefined) => typeof value === "number" ? decimal(String(value)) : undefined;

  function checkText(text: string, path: string) {
    for (const reference of references(text)) {
      if (!supported.has(reference)) add("UNGROUNDED_REFERENCE", path, "A cited identifier is absent verbatim from the inputs.");
    }
    for (const quote of quotes(text)) {
      if (!sources.some((source) => source.includes(quote))) {
        add("UNGROUNDED_QUOTE", path, "A quoted span is absent verbatim from the inputs.");
      }
    }
  }

  function visit(node: JsonValue, path: string) {
    if (typeof node === "string") checkText(node, path);
    else if (isJsonArray(node)) node.forEach((item, index) => visit(item, pointer(path, index)));
    else if (isJsonObject(node)) {
      for (const key of lineArrays) {
        const items = node[key];
        if (!isJsonArray(items)) continue;
        let sum = decimal("0");
        let quantities = decimal("0");
        let sumKnown = true;
        let quantitiesKnown = true;
        const itemsPath = pointer(path, key);
        items.forEach((item, index) => {
          const itemPath = pointer(itemsPath, index);
          if (!isJsonObject(item)) {
            sumKnown = quantitiesKnown = false;
            return;
          }
          const quantity = number(item.quantity);
          if (quantity) quantities = addDecimals(quantities, quantity);
          else quantitiesKnown = false;
          const units = unitKeys.filter((field) => has(item, field));
          const amounts = amountKeys.filter((field) => has(item, field));
          const unit = number(item[units[0]]);
          const derived = quantity && unit ? {
            coefficient: quantity.coefficient * unit.coefficient,
            exponent: quantity.exponent + unit.exponent,
          } : undefined;
          if (units.length && !derived) mismatch(itemPath);
          for (const field of units) {
            const value = number(item[field]);
            if (!value || !unit || compareDecimals(value, unit) !== BigInt(0)) mismatch(pointer(itemPath, field));
          }
          const line = derived ?? number(item[amounts[0]]);
          for (const field of amounts) {
            const value = number(item[field]);
            if (!value || !line || compareDecimals(value, line) !== BigInt(0)) mismatch(pointer(itemPath, field));
          }
          if (line) sum = addDecimals(sum, line);
          else sumKnown = false;
        });
        for (const field of countKeys) {
          if (has(node, field) && node[field] !== items.length) mismatch(pointer(path, field));
        }
        for (const [keys, expected, known] of [[totalKeys, sum, sumKnown], [quantityKeys, quantities, quantitiesKnown]] as const) {
          for (const field of keys) {
            if (!has(node, field)) continue;
            const value = number(node[field]);
            if (!known || !value || compareDecimals(value, expected) !== BigInt(0)) mismatch(pointer(path, field));
          }
        }
      }
      for (const key of Object.keys(node).sort()) {
        const child = pointer(path, key);
        checkText(key, child);
        const value = node[key];
        if (quoteKeys.has(key) && typeof value === "string" && value.trim() &&
            !sources.some((source) => source.includes(value))) {
          add("UNGROUNDED_QUOTE", child, "A quoted span is absent verbatim from the inputs.");
        }
        visit(value, child);
      }
    }
  }
  if (output !== undefined) visit(output, "");
  return diffs;
}
