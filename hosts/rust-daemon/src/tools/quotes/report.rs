use std::fmt::{Display, Write};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use super::parse::{Fact, Offer, Tax};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Row {
    pub path: String,
    pub version: Option<String>,
    pub offer: Offer,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Status {
    Current,
    Changed,
    Unavailable,
    Expired,
}

#[derive(Serialize)]
pub(super) struct SourceStatus<'a> {
    pub path: &'a str,
    pub status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Comparison<'a> {
    pub(super) run_id: &'a str,
    pub(super) message_id: &'a str,
    pub(super) sources: [SourceStatus<'a>; 2],
    pub(super) markdown: String,
    pub(super) draft: Option<String>,
    #[serde(skip)]
    pub(super) pending: Option<String>,
}

impl<T> Fact<T> {
    fn cite(&self, display: impl Display) -> String {
        format!("{display} · {}", self.at)
    }
}

fn simple<T: Display>(field: &Option<Fact<T>>) -> String {
    field
        .as_ref()
        .map_or_else(|| "Not stated".to_string(), |f| f.cite(&f.value))
}

fn price(value: u64) -> String {
    let s = format!("{}.{:04}", value / 10_000, value % 10_000);
    if s.ends_with("00") {
        s[..s.len() - 2].to_string()
    } else {
        s
    }
}

fn money(cents: u128) -> String {
    format!("{}.{:02}", cents / 100, cents % 100)
}

fn tax_basis(tax: &Tax) -> String {
    match tax {
        Tax::Included => "Included".to_string(),
        Tax::Exempt => "No tax".to_string(),
        Tax::Extra {
            basis_points,
            on_delivery,
        } => format!(
            "{}% on {}",
            money(u128::from(*basis_points)),
            match on_delivery {
                Some(true) => "goods and delivery",
                Some(false) => "goods",
                None => "unspecified base",
            }
        ),
    }
}

struct Totals {
    quantity: u64,
    price: u64,
    goods: u128,
    delivery: u128,
    tax: u128,
    total: u128,
}

fn amount(field: &Option<Fact<u64>>) -> String {
    field
        .as_ref()
        .map_or_else(|| "Not stated".to_string(), |f| f.cite(price(f.value)))
}

impl Row {
    fn who(&self) -> &str {
        self.offer.vendor.as_ref().map_or(&self.path, |f| &f.value)
    }

    fn currency(&self) -> &str {
        self.offer
            .currency
            .as_ref()
            .map_or("", |f| f.value.as_str())
    }

    fn totals(&self) -> Result<Totals, String> {
        let o = &self.offer;
        let Some(fee) = &o.delivery else {
            let id = o
                .reference
                .as_ref()
                .map_or(String::new(), |f| format!(" quote {}", f.value));
            return Err(format!(
                "What is the delivery charge for {}{id}?",
                self.who()
            ));
        };
        if let Some(issue) = o.issues.first() {
            return Err(format!("Please {issue} in {}.", self.path));
        }
        let missing = |term| format!("Please confirm the {term} for {}.", self.who());
        let quantity = o.quantity.as_ref().ok_or_else(|| missing("quantity"))?;
        let unit = o.price.as_ref().ok_or_else(|| missing("unit price"))?;
        o.currency.as_ref().ok_or_else(|| missing("currency"))?;
        let basis = o.tax.as_ref().ok_or_else(|| missing("tax basis"))?;
        // Inputs are bounded to 9 whole digits, 4 fractional digits and 10^6 units.
        let goods = (u128::from(unit.value) * u128::from(quantity.value) + 50) / 100;
        let delivery = (u128::from(fee.value) + 50) / 100;
        let tax = match basis.value {
            Tax::Included | Tax::Exempt => 0,
            Tax::Extra {
                basis_points,
                on_delivery,
            } => {
                let base = match on_delivery {
                    Some(true) => goods + delivery,
                    Some(false) => goods,
                    None if delivery == 0 || basis_points == 0 => goods,
                    None => {
                        return Err(format!(
                            "Does the tax on {} also apply to delivery?",
                            self.who()
                        ))
                    }
                };
                (base * u128::from(basis_points) + 5_000) / 10_000
            }
        };
        let total = goods + delivery + tax;
        if let Some(stated) = &o.stated_total {
            if (u128::from(stated.value) + 50) / 100 != total {
                return Err(format!("The total at {} in {} differs from the recomputed {} {}. Please confirm the charges.", stated.at, self.path, self.currency(), money(total)));
            }
        }
        Ok(Totals {
            quantity: quantity.value,
            price: unit.value,
            goods,
            delivery,
            tax,
            total,
        })
    }

    fn cells(&self, status: Status) -> [String; 10] {
        let o = &self.offer;
        if matches!(status, Status::Unavailable | Status::Changed) {
            let mut cells = std::array::from_fn(|_| "—".to_string());
            cells[0] = match status {
                Status::Changed => "Changed · withdrawn",
                _ => "Unavailable",
            }
            .to_string();
            return cells;
        }
        let mut supplier = o
            .vendor
            .as_ref()
            .map_or_else(|| "See filename".to_string(), |f| f.cite(&f.value));
        if let Some(id) = &o.reference {
            let _ = write!(supplier, " / {}", id.cite(&id.value));
        }
        let tax = o
            .tax
            .as_ref()
            .map_or_else(|| "Not stated".to_string(), |f| f.cite(tax_basis(&f.value)));
        let mut expiry = simple(&o.expiry);
        if status == Status::Expired {
            expiry.push_str(" (expired)");
        }
        let item = match (&o.item, &o.unit) {
            (Some(name), Some(unit)) => {
                format!("{} / {}", name.cite(&name.value), unit.cite(&unit.value))
            }
            (Some(_), None) => simple(&o.item),
            _ => simple(&o.unit),
        };
        let (math, total) = match self.totals() {
            Ok(t) => (
                format!(
                    "({} × {} → {}) + {} delivery + {} tax",
                    t.quantity,
                    price(t.price),
                    money(t.goods),
                    money(t.delivery),
                    money(t.tax)
                ),
                format!("**{} {}**", self.currency(), money(t.total)),
            ),
            Err(_) => ("—".to_string(), "Unresolved".to_string()),
        };
        [
            supplier,
            item,
            simple(&o.quantity),
            amount(&o.price),
            simple(&o.currency),
            tax,
            amount(&o.delivery),
            expiry,
            math,
            total,
        ]
    }
}

fn decision([a, b]: &[Row; 2], statuses: [Status; 2]) -> Result<(String, String), String> {
    for (row, status) in [a, b].into_iter().zip(statuses) {
        match status {
            Status::Unavailable => {
                return Err(format!(
                    "I couldn't verify {}. Check the file and read access, then compare again.",
                    row.path
                ))
            }
            Status::Changed => {
                return Err(format!(
                    "{} changed. Compare the current files again before choosing.",
                    row.path
                ))
            }
            Status::Expired => {
                return Err(format!(
                    "{} has expired. Please get a current quote.",
                    row.path
                ))
            }
            Status::Current => {}
        }
    }
    // A missing delivery charge blocks comparison even when another
    // term in the other offer also needs confirmation.
    if b.offer.delivery.is_none() {
        b.totals()?;
    }
    let left = a.totals()?;
    let right = b.totals()?;
    if a.currency() != b.currency() {
        return Err(format!(
            "How many {} per {} should I use? Both totals are in their original currencies.",
            a.currency(),
            b.currency()
        ));
    }
    let item = |row: &Row| row.offer.item.as_ref().map(|f| f.value.clone());
    let unit = |row: &Row| row.offer.unit.as_ref().map(|f| f.value.clone());
    if a.offer.quantity.as_ref().map(|f| f.value) != b.offer.quantity.as_ref().map(|f| f.value) {
        return Err("Please confirm the same quantity for both offers.".into());
    }
    if item(a) != item(b) || unit(a) != unit(b) || (item(a).is_none() && unit(a).is_none()) {
        return Err(
            "Please confirm matching items and units, including the number in each pack.".into(),
        );
    }
    if left.total == right.total {
        return Err(format!(
            "Both delivered totals are {} {}. Price alone doesn't settle the choice.",
            a.currency(),
            money(left.total)
        ));
    }
    let (winner, cost, other, other_cost) = if left.total < right.total {
        (a, left, b, right)
    } else {
        (b, right, a, left)
    };
    let code = winner.currency();
    let savings = money(other_cost.total - cost.total);
    let mut note = if a.offer.expiry.is_none() || b.offer.expiry.is_none() {
        "If both offers are still valid, ".to_string()
    } else {
        String::new()
    };
    let _ = write!(
        note,
        "**{}** is cheaper delivered by **{code} {savings}** ({} − {}). ",
        winner.who(),
        money(other_cost.total),
        money(cost.total)
    );
    let without_delivery = |row: &Row, t: &Totals| {
        let mut value = t.goods;
        if let Some(Fact {
            value: Tax::Extra { basis_points, .. },
            ..
        }) = row.offer.tax
        {
            value += (t.goods * u128::from(basis_points) + 5_000) / 10_000;
        }
        value
    };
    let before = without_delivery(winner, &cost);
    let rival = without_delivery(other, &other_cost);
    if before > rival {
        let _ = write!(note, "Delivery changes the choice. {} costs {code} {} less before delivery, but its delivery and related tax cost {code} {} more.", other.who(), money(before - rival), money((other_cost.total - rival) - (cost.total - before)));
    } else if before == rival {
        note.push_str("Delivery breaks the tie.");
    } else {
        let _ = write!(note, "{} also costs less before delivery. A {code} {savings} increase in its delivered total would tie the offers.", winner.who());
    }
    let o = &winner.offer;
    let greeting = o
        .contact
        .as_ref()
        .map_or("Hello".to_string(), |f| format!("Hi {}", f.value));
    let reference = o
        .reference
        .as_ref()
        .map_or(String::new(), |f| format!(" under quote {}", f.value));
    let quantity = cost.quantity;
    let description = o
        .item
        .as_ref()
        .or(o.unit.as_ref())
        .map_or("units", |f| f.value.as_str());
    let draft = format!("{greeting}, could you confirm that your offer{reference} is still valid for {quantity} × {description} at {code} {} including delivery and applicable tax? Please confirm the delivery date as well.", money(cost.total));
    Ok((note, draft))
}

pub(super) fn render<'a>(
    run_id: &'a str,
    message_id: &'a str,
    rows: &'a [Row; 2],
    versions: [Option<String>; 2],
    today: NaiveDate,
) -> Comparison<'a> {
    let sources = std::array::from_fn(|i| {
        let row = &rows[i];
        let status = match (&row.version, &versions[i]) {
            (Some(old), Some(new)) if old != new => Status::Changed,
            (Some(_), Some(_)) if row.offer.expiry.as_ref().is_some_and(|e| e.value < today) => {
                Status::Expired
            }
            (Some(_), Some(_)) => Status::Current,
            _ => Status::Unavailable,
        };
        SourceStatus {
            path: &row.path,
            status,
            version: row.version.as_deref().filter(|_| status == Status::Current),
        }
    });
    let left = rows[0].cells(sources[0].status);
    let right = rows[1].cells(sources[1].status);
    let mut markdown = format!(
        "| Quote | \x60{}\x60 | \x60{}\x60 |\n|---|---|---|\n",
        rows[0].path, rows[1].path
    );
    let labels = [
        "Supplier",
        "Item / unit",
        "Quantity",
        "Unit price",
        "Currency",
        "Tax",
        "Delivery",
        "Valid through",
        "Calculation",
        "Delivered",
    ];
    for ((label, a), b) in labels.into_iter().zip(left).zip(right) {
        let _ = writeln!(markdown, "| {label} | {a} | {b} |");
    }
    markdown.push_str("\nPrices use the cited terms above. Round goods, delivery and additional tax separately to two decimals, half up, then add. Optional extras excluded.\n\n");
    let (draft, pending) = match decision(rows, [sources[0].status, sources[1].status]) {
        Ok((note, draft)) => {
            markdown.push_str(&note);
            (Some(draft), None)
        }
        Err(question) => {
            let _ = write!(markdown, "{question} No supplier selected.");
            (None, Some(question))
        }
    };
    Comparison {
        run_id,
        message_id,
        sources,
        markdown,
        draft,
        pending,
    }
}
