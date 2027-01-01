//! Times, money and counts in the words the owner reads.

use chrono::{DateTime, Datelike, Days, FixedOffset, NaiveDate, TimeZone, Timelike};

/// The time now, at the owner's own offset from UTC.
#[derive(Clone, Copy, Debug)]
pub struct Clock {
    now: DateTime<FixedOffset>,
}

impl Clock {
    pub fn now() -> Self {
        Self {
            now: chrono::Local::now().fixed_offset(),
        }
    }

    #[cfg(test)]
    pub fn at(text: &str) -> Self {
        Self {
            now: DateTime::parse_from_rfc3339(text).unwrap(),
        }
    }

    pub fn ms(&self) -> u64 {
        millis(self.now)
    }

    pub fn offset_minutes(&self) -> i32 {
        self.now.offset().local_minus_utc() / 60
    }

    pub fn hour(&self) -> u32 {
        self.now.hour()
    }

    fn read(&self, at_ms: u64) -> DateTime<FixedOffset> {
        i64::try_from(at_ms)
            .ok()
            .and_then(|at| self.now.offset().timestamp_millis_opt(at).single())
            .unwrap_or(self.now)
    }

    /// The day `back` days before today.
    pub fn day(&self, back: u64) -> NaiveDate {
        let today = self.now.date_naive();
        today.checked_sub_days(Days::new(back)).unwrap_or(today)
    }

    /// When the day `back` days before today began.
    pub fn midnight(&self, back: u64) -> u64 {
        self.start_of(self.day(back))
    }

    pub fn month_start(&self) -> u64 {
        let today = self.now.date_naive();
        self.start_of(today.with_day(1).unwrap_or(today))
    }

    fn start_of(&self, day: NaiveDate) -> u64 {
        day.and_hms_opt(0, 0, 0)
            .and_then(|start| self.now.offset().from_local_datetime(&start).single())
            .map_or(0, millis)
    }

    /// `7:05`
    pub fn time(&self, at_ms: u64) -> String {
        self.read(at_ms).format("%-H:%M").to_string()
    }

    /// `today at 7:05`, `yesterday at 7:05` or `3 Jan at 7:05`
    pub fn moment(&self, at_ms: u64) -> String {
        let at = self.read(at_ms);
        let days = (at.date_naive() - self.now.date_naive()).num_days();
        let day = match days {
            0 => "today".to_string(),
            -1 => "yesterday".to_string(),
            1 => "tomorrow".to_string(),
            _ => short_day(at.date_naive()),
        };
        format!("{day} at {}", at.format("%-H:%M"))
    }

    /// `20 minutes ago`
    pub fn ago(&self, at_ms: u64) -> String {
        match self.ms().saturating_sub(at_ms) / 1000 {
            0..60 => "just now".to_string(),
            seconds => format!("{} ago", span(seconds)),
        }
    }
}

fn millis(at: DateTime<FixedOffset>) -> u64 {
    u64::try_from(at.timestamp_millis()).unwrap_or(0)
}

/// `3 Jan`
pub fn short_day(day: NaiveDate) -> String {
    day.format("%-d %b").to_string()
}

/// `3 days`, in its largest unit.
pub fn span(seconds: u64) -> String {
    match seconds {
        0..60 => "a moment".to_string(),
        60..3_600 => many(seconds / 60, "minute"),
        3_600..86_400 => many(seconds / 3_600, "hour"),
        _ => many(seconds / 86_400, "day"),
    }
}

/// `1 job`, `2 jobs`
pub fn many(count: u64, thing: &str) -> String {
    let ending = if count == 1 { "" } else { "s" };
    format!("{} {thing}{ending}", number(count))
}

/// `1,284`
pub fn number(value: u64) -> String {
    let digits = value.to_string();
    let mut text = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

/// `940`, `12k`, `1.2M`
pub fn tokens(value: u64) -> String {
    match value {
        0..1_000 => value.to_string(),
        1_000..999_500 => format!("{:.0}k", value as f64 / 1e3),
        999_500..999_950_000 => format!("{:.1}M", value as f64 / 1e6),
        _ => format!("{:.1}B", value as f64 / 1e9),
    }
}

/// Millionths of a dollar, as `$9.41`.
pub fn money(micros: u64) -> String {
    match micros {
        1..5_000 => "under $0.01".to_string(),
        _ => {
            let cents = (micros + 5_000) / 10_000;
            format!("${}.{:02}", number(cents / 100), cents % 100)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_at_the_owners_offset() {
        let clock = Clock::at("2027-01-01T09:30:00+08:00");
        let at = |text: &str| Clock::at(text).ms();
        assert_eq!(clock.time(at("2026-12-31T23:05:00Z")), "7:05");
        assert_eq!(clock.moment(at("2026-12-31T23:05:00Z")), "today at 7:05");
        assert_eq!(
            clock.moment(at("2026-12-31T15:00:00Z")),
            "yesterday at 23:00"
        );
        assert_eq!(clock.moment(at("2027-01-08T00:00:00Z")), "8 Jan at 8:00");
        assert_eq!(clock.ago(clock.ms() - 20 * 60_000), "20 minutes ago");
        assert_eq!(clock.ago(clock.ms() + 5), "just now");
        assert_eq!(clock.midnight(0), at("2026-12-31T16:00:00Z"));
        assert_eq!(clock.midnight(1), at("2026-12-30T16:00:00Z"));
        assert_eq!(clock.month_start(), at("2026-12-31T16:00:00Z"));
        assert_eq!(clock.offset_minutes(), 480);
    }

    #[test]
    fn counts_and_money_are_short() {
        assert_eq!(number(1_284), "1,284");
        assert_eq!(number(12), "12");
        assert_eq!(number(1_000_000), "1,000,000");
        assert_eq!(many(1, "job"), "1 job");
        assert_eq!(many(0, "job"), "0 jobs");
        assert_eq!(tokens(940), "940");
        assert_eq!(tokens(12_400), "12k");
        assert_eq!(tokens(999_999), "1.0M");
        assert_eq!(money(0), "$0.00");
        assert_eq!(money(900), "under $0.01");
        assert_eq!(money(9_407_000), "$9.41");
        assert_eq!(money(1_234_500_000), "$1,234.50");
        assert_eq!(span(3 * 86_400 + 5), "3 days");
        assert_eq!(span(3_700), "1 hour");
    }
}
