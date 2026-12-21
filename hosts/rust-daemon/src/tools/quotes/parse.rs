//! Single-item local offers. Only explicit, attributable terms are evidence.
use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::source::Source;

macro_rules! pattern {
    ($expr:expr) => {{
        static PATTERN: LazyLock<Regex> = LazyLock::new(|| Regex::new($expr).unwrap());
        &*PATTERN
    }};
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Request {
    pub paths: [String; 2],
    order: Option<(u64, String)>,
}

impl Request {
    pub fn parse(text: &str) -> Option<Self> {
        if text.len() > 1024 || text.trim().chars().any(char::is_control) {
            return None;
        }
        // Leave multi-step instructions, formatting requests and writes to ordinary chat.
        let m = pattern!(r#"(?ix)^(?:please\s+)?compare\s+(?:the\s+)?(?:two\s+)?(?:local\s+)?(?:supplier\s+)?(?:quotes|quotations|offers)(?:\s+(?:in|from))?\s*:?\s+("[^"]+"|\x60[^\x60]+\x60|[^\s,]+)(?:\s+(?:and|vs\.?)\s+|,\s*)("[^"]+"|\x60[^\x60]+\x60|[^\s,]+?)(?:\s+for\s+([1-9][0-9]{0,6})(?:\s+([\p{L}-]+))?)?(?:\s+(?:with|including)\s+delivery)?(?:,?\s+and\s+draft\s+(?:a\s+)?(?:local\s+)?reply)?[.?!]?$"#)
            .captures(text.trim())?;
        let paths = [
            m[1].trim_matches(['"', '\x60']).to_owned(),
            m[2].trim_matches(['"', '\x60']).to_owned(),
        ];
        if paths[0].eq_ignore_ascii_case(&paths[1])
            || paths.iter().any(|path| {
                path.len() > 220
                    || path
                        .chars()
                        .any(|c| !(c.is_alphanumeric() || " /.-_()".contains(c)))
                    || path
                        .split('/')
                        .any(|s| matches!(s, "" | "." | "..") || s.trim() != s || s.ends_with('.'))
                    || !pattern!(r"(?i)\.(txt|md|csv|docx|pdf|xlsx)$").is_match(path)
            })
        {
            return None;
        }
        let order = match m.get(3) {
            None => None,
            Some(count) => Some((
                quantity(count.as_str())?,
                m.get(4).map_or("", |v| v.as_str()).to_owned(),
            )),
        };
        Some(Self { paths, order })
    }
}

pub(in crate::tools) fn reader(path: &str) -> &'static str {
    if pattern!(r"(?i)\.(docx|pdf|xlsx)$").is_match(path) {
        "read_document"
    } else {
        "read_file"
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Fact<T> {
    pub value: T,
    pub at: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Tax {
    Included,
    Exempt,
    Extra {
        basis_points: u64,
        on_delivery: Option<bool>,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Offer {
    pub vendor: Option<Fact<String>>,
    pub reference: Option<Fact<String>>,
    pub contact: Option<Fact<String>>,
    pub item: Option<Fact<String>>,
    pub unit: Option<Fact<String>>,
    pub quantity: Option<Fact<u64>>,
    pub currency: Option<Fact<String>>,
    // Monetary inputs are ten-thousandths, percentages are basis points.
    pub price: Option<Fact<u64>>,
    pub delivery: Option<Fact<u64>>,
    pub tax: Option<Fact<Tax>>,
    pub expiry: Option<Fact<NaiveDate>>,
    pub stated_total: Option<Fact<u64>>,
    pub issues: Vec<String>,
}

fn put<T: Eq>(
    slot: &mut Option<Fact<T>>,
    value: T,
    at: &str,
    name: &str,
    issues: &mut Vec<String>,
) {
    if let Some(prior) = slot {
        if prior.value == value && prior.at == "request" && at != "request" {
            prior.at = at.to_string();
        } else if prior.value != value {
            issues.push(format!("conflicting {name} at {} and {at}", prior.at));
        }
    } else {
        *slot = Some(Fact {
            value,
            at: at.to_string(),
        });
    }
}

fn quantity(raw: &str) -> Option<u64> {
    raw.parse::<u64>()
        .ok()
        .filter(|v| (1..=1_000_000).contains(v))
}

fn decimal(raw: &str, places: u32) -> Option<u64> {
    let (whole, fraction) = raw.split_once('.').unwrap_or((raw, ""));
    if whole.len() > 9
        || fraction.len() > places as usize
        || whole.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let digits = format!("{whole}{fraction}").parse::<u64>().ok()?;
    Some(digits * 10_u64.pow(places - fraction.len() as u32))
}

fn label(raw: &str) -> Option<String> {
    let s = raw.trim();
    (s.len() <= 80
        && s.chars().next()?.is_alphanumeric()
        && s.chars()
            .all(|c| c.is_alphanumeric() || " &'./-()".contains(c)))
    .then(|| s.to_string())
}

pub(super) fn normalized(s: &str) -> String {
    let key = s.trim().to_lowercase();
    match key.as_str() {
        "pcs" | "pc" | "each" | "ea" | "piece" | "pieces" | "units" | "unit" => "each".to_string(),
        "boxes" => "box".to_string(),
        "kilograms" | "kilogram" | "kgs" => "kg".to_string(),
        "glasses" => "glass".to_string(),
        _ if key.len() > 3
            && !key.ends_with("ss")
            && !key.ends_with("us")
            && !key.ends_with("is") =>
        {
            key.strip_suffix('s').unwrap_or(&key).to_string()
        }
        _ => key,
    }
}

enum Amount {
    Each,
    Delivery,
    Total,
}

impl Offer {
    fn unit_or_item(&mut self, text: &str, at: &str) {
        if text.is_empty() {
            return;
        }
        let key = normalized(text);
        if matches!(
            key.as_str(),
            "each"
                | "box"
                | "pack"
                | "carton"
                | "case"
                | "kg"
                | "g"
                | "lb"
                | "pair"
                | "set"
                | "dozen"
                | "litre"
                | "liter"
                | "m"
        ) {
            put(&mut self.unit, key, at, "units", &mut self.issues);
        } else if let Some(name) = label(text) {
            put(
                &mut self.item,
                normalized(&name),
                at,
                "items",
                &mut self.issues,
            );
        } else {
            self.issues.push(format!("check the unit at {at}"));
        }
    }

    fn set_currency(&mut self, code: &str, at: &str) {
        let code = code.to_ascii_uppercase();
        let value = match code.as_str() {
            "RM" => "MYR",
            "MYR" | "SGD" | "USD" | "EUR" | "GBP" | "AUD" | "CAD" | "NZD" | "INR" | "CNY"
            | "THB" | "HKD" => &code,
            _ => {
                self.issues
                    .push(format!("confirm the currency and its rounding at {at}"));
                return;
            }
        };
        put(
            &mut self.currency,
            value.to_string(),
            at,
            "currencies",
            &mut self.issues,
        );
    }

    fn money(&mut self, amount: Amount, text: &str, at: &str) {
        let parsed = pattern!(r"(?i)^([a-z]{2,3})?\s*(\d+(?:\.\d{1,4})?)\s*([a-z]{3})?$")
            .captures(text.trim());
        if let Some(m) = parsed {
            if let Some(value) = decimal(&m[2], 4) {
                for unit in [m.get(1), m.get(3)].into_iter().flatten() {
                    self.set_currency(unit.as_str(), at);
                }
                let (slot, field) = match amount {
                    Amount::Each => (&mut self.price, "unit prices"),
                    Amount::Delivery => (&mut self.delivery, "delivery charges"),
                    Amount::Total => (&mut self.stated_total, "delivered totals"),
                };
                put(slot, value, at, field, &mut self.issues);
                return;
            }
        }
        self.issues.push(format!("confirm the amount at {at}"));
    }

    fn set_tax(&mut self, raw: &str, at: &str) {
        let value = match raw.trim().to_ascii_lowercase().as_str() {
            "included" | "inclusive" | "included in price" | "inclusive of tax" => Some(Tax::Included),
            "none" | "exempt" | "no tax" | "0%" | "not applicable" => Some(Tax::Exempt),
            text => pattern!(r"^(?:(?:excluded|extra|add|exclusive)\s+)?([0-9]+(?:\.[0-9]{1,2})?)\s*%(?:\s+(?:extra|excluded|exclusive))?(?:\s+on\s+(.+))?$")
                .captures(text).and_then(|m| {
                    let basis_points = decimal(&m[1], 2).filter(|n| *n <= 10_000)?;
                    let on_delivery = match m.get(2).map(|m| m.as_str()) {
                        None => None,
                        Some("goods" | "goods only" | "items" | "subtotal") => Some(false),
                        Some("goods and delivery" | "goods + delivery" | "order" | "total") => Some(true),
                        _ => return None,
                    };
                    Some(Tax::Extra { basis_points, on_delivery })
                }),
        };
        if let Some(value) = value {
            put(&mut self.tax, value, at, "tax terms", &mut self.issues);
        } else {
            self.issues.push(format!("confirm the tax basis at {at}"));
        }
    }

    fn count(&mut self, raw: &str, name: &str, at: &str) {
        if let Some(n) = quantity(raw) {
            put(&mut self.quantity, n, at, "quantities", &mut self.issues);
            self.unit_or_item(name, at);
        } else {
            self.issues.push(format!("confirm the quantity at {at}"));
        }
    }

    fn unit_price(&mut self, raw: &str, at: &str) {
        let Some(m) =
            pattern!(r"(?i)^(.+?)(?:\s+(each|ea)|(?:\s+per\s+|\s*/\s*)([\p{L}]+))?$").captures(raw)
        else {
            self.issues.push(format!("confirm the unit price at {at}"));
            return;
        };
        self.money(Amount::Each, &m[1], at);
        if let Some(unit) = m.get(2).or(m.get(3)) {
            self.unit_or_item(unit.as_str(), at);
        }
    }

    fn parse_term(&mut self, text: &str, at: &str) {
        if text.is_empty()
            || pattern!(r"(?i)^(?:supplier quote|quotation|(?:term|field|detail): value)$")
                .is_match(text)
        {
            return;
        }
        if let Some(m) = pattern!(r"(?i)^(supplier|vendor|quote(?: id| number| ref)?|reference|contact|item|product|unit price|unit|uom|currency|quantity|qty|price per unit|price each|delivered total|grand total|total|valid until|valid through|expires?|expiry(?: date)?|valid to)\s*(?::|=|,|\s)\s*(.+)$").captures(text) {
            let raw = m[2].trim();
            match m[1].to_ascii_lowercase().as_str() {
                "quantity" | "qty" => {
                    let (n, item) = raw.split_once(' ').unwrap_or((raw, ""));
                    self.count(n, item.trim(), at);
                }
                "currency" => self.set_currency(raw, at),
                "unit price" | "price per unit" | "price each" => self.unit_price(raw, at),
                "total" | "grand total" | "delivered total" => self.money(Amount::Total, raw, at),
                "unit" | "uom" => self.unit_or_item(raw, at),
                "valid until" | "valid through" | "valid to" | "expires" | "expire" | "expiry" | "expiry date" => {
                    let date = ["%Y-%m-%d", "%d %b %Y", "%d %B %Y"].iter()
                        .find_map(|fmt| NaiveDate::parse_from_str(raw, fmt).ok());
                    if let Some(day) = date {
                        put(&mut self.expiry, day, at, "expiry dates", &mut self.issues);
                    } else {
                        self.issues.push(format!("confirm the expiry date at {at}"));
                    }
                }
                key => {
                    let (slot, field) = match key {
                        "vendor" | "supplier" => (&mut self.vendor, "suppliers"),
                        "contact" => (&mut self.contact, "contacts"),
                        "item" | "product" => (&mut self.item, "items"),
                        _ => (&mut self.reference, "quote references"),
                    };
                    if let Some(value) = label(raw) {
                        let value = if field == "items" { normalized(&value) } else { value };
                        put(slot, value, at, field, &mut self.issues);
                    } else {
                        self.issues.push(format!("check the {field} at {at}"));
                    }
                }
            }
            return;
        }
        if let Some(m) = pattern!(r"(?i)^(?:tax(?: basis)?|sst|vat|gst)\s*[:,=]?\s*(.+)$").captures(text) {
            self.set_tax(&m[1], at);
        } else if pattern!(r"(?i)^(?:no tax|tax exempt)$").is_match(text) {
            self.set_tax("exempt", at);
        } else if let Some(m) = pattern!(r"(?i)^(?:delivery|shipping|freight)(?: charge| fee| cost)?\s*[:,=]?\s*(.+?)(?:\s+per order)?$").captures(text) {
            match m[1].to_ascii_lowercase().as_str() {
                "free" | "included" | "is free" | "is included" | "no charge" => self.money(Amount::Delivery, "0", at),
                _ => self.money(Amount::Delivery, &m[1], at),
            }
        } else if pattern!(r"(?i)^free (?:shipping|delivery)$").is_match(text) {
            self.money(Amount::Delivery, "0", at);
        } else if let Some(m) = pattern!(r"(?i)^free delivery from ([0-9]+) units?, otherwise (.+?) per order$").captures(text) {
            if let Some((limit, n)) = quantity(&m[1]).zip(self.quantity.as_ref().map(|q|q.value)) {
                self.money(Amount::Delivery, if n >= limit { "0" } else { &m[2] }, at);
            } else {
                self.issues.push(format!("check the delivery threshold at {at}"));
            }
        } else if let Some(m) = pattern!(r"(?i)^([0-9]+)\s+([\p{L} -]+?)\s+(?:at|@)\s*(.+?)(\s+with delivery included)?$").captures(text) {
            self.count(&m[1], &m[2], at);
            self.unit_price(&m[3], at);
            if m.get(4).is_some() {
                self.money(Amount::Delivery, "0", at);
            }
        } else if let Some(m) = pattern!(r"(?i)^([\p{L}-]+(?: [\p{L}-]+)*)\s+([a-z]{2,3}\s*\d+(?:\.\d+)?\s+(?:each|per [\p{L}]+))$").captures(text) {
            self.unit_or_item(&m[1], at);
            self.unit_price(&m[2], at);
        } else if !pattern!(r"(?i)^(?:optional\s+.+|pickup is free)$").is_match(text) {
            self.issues.push(format!("review the unrecognized term at {at}"));
        }
    }

    pub fn extract(source: &Source, request: &Request) -> Self {
        let mut offer = Self::default();
        if source.partial {
            offer
                .issues
                .push("confirm omitted document content".to_string());
        }
        if let Some((n, item)) = &request.order {
            offer.count(&n.to_string(), item, "request");
        }
        let mut deferred = Vec::new();
        for (at, line) in &source.lines {
            let line = line.trim().trim_end_matches('.');
            if line.contains('|') {
                let parts: Vec<_> = line.split('|').map(|s| label(s.trim())).collect();
                if let [Some(vendor), Some(id), ..] = parts.as_slice() {
                    if parts.len() <= 3
                        && parts.iter().all(Option::is_some)
                        && pattern!(r"^[A-Za-z0-9/-]+$").is_match(id)
                    {
                        put(
                            &mut offer.vendor,
                            vendor.clone(),
                            at,
                            "suppliers",
                            &mut offer.issues,
                        );
                        put(
                            &mut offer.reference,
                            id.clone(),
                            at,
                            "quote references",
                            &mut offer.issues,
                        );
                        if let Some(Some(contact)) = parts.get(2) {
                            put(
                                &mut offer.contact,
                                contact.clone(),
                                at,
                                "contacts",
                                &mut offer.issues,
                            );
                        }
                        continue;
                    }
                }
            }
            for part in pattern!(r"\.\s+|;\s*").split(line) {
                let term = part.trim();
                if term.to_ascii_lowercase().starts_with("free delivery from ") {
                    deferred.push((term, at));
                } else {
                    offer.parse_term(term, at);
                }
            }
            if offer.issues.len() >= 5 {
                break;
            }
        }
        for (term, at) in deferred {
            offer.parse_term(term, at);
        }
        offer
    }
}
