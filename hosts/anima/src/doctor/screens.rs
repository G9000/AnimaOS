//! Draws each page. `design/phosphor/terminal.html` shows what they should
//! look like.

use ratatui::crossterm::event::KeyCode;
use ratatui::layout::Rect;

use super::app::{answers, App, Hit, Look, Page, Tested};
use super::canvas::{width, Canvas, Ink};
use super::data::{Leads, Mark, Period, Problem, Shelf};
use super::words::{many, money, tokens};

/// The whole screen, and the one for a smaller window.
pub const FULL: (u16, u16) = (100, 30);
pub const SMALL: (u16, u16) = (80, 24);

/// The parts of a drawn screen that can be clicked.
pub type Hits = Vec<(Rect, Hit)>;

struct Screen<'a> {
    app: &'a App,
    canvas: &'a mut Canvas,
    hits: Hits,
    columns: u16,
    rows: u16,
    small: bool,
    /// The moment the moving pictures show.
    time: f32,
}

/// Draws the page `app` is on, and answers what can be clicked.
pub fn draw(app: &App, canvas: &mut Canvas) -> Hits {
    let (columns, rows) = (canvas.columns(), canvas.rows());
    let mut screen = Screen {
        small: (columns, rows) != FULL,
        // Short enough to stay exact in the noise; the jump is once an hour.
        time: if app.still {
            6.0
        } else {
            (app.time % 3600.0) as f32
        },
        app,
        canvas,
        hits: Vec::new(),
        columns,
        rows,
    };
    screen.top();
    match (&app.look, app.page) {
        _ if app.off() => screen.stopped(),
        (Some(Look::Seen(_)), Page::Health) => match app.problem() {
            Some(problem) => screen.problem(&problem),
            None => screen.health(),
        },
        (Some(Look::Seen(_)), Page::Usage) => screen.usage(),
        (Some(Look::Seen(_)), Page::Available) => screen.available(),
        (Some(Look::Seen(_)), Page::Activity) => screen.activity(),
        (Some(Look::Locked), _) => screen.plain(
            "I’m running, but I can’t look inside from here.",
            "This terminal does not have the right key. Press o to open the app.",
        ),
        (Some(Look::Silent), _) => screen.plain(
            "I’m running, but not answering.",
            "I keep trying. Restarting me often helps: anima restart",
        ),
        _ => screen.plain("Looking…", ""),
    }
    screen.hits
}

impl Mark {
    fn sign(self) -> (&'static str, Ink) {
        match self {
            Mark::Fine => ("✓", Ink::Ok),
            Mark::Care => ("!", Ink::Warn),
            Mark::Off => ("·", Ink::Muted),
            Mark::Working => ("■", Ink::Pink),
        }
    }
}

impl Screen<'_> {
    fn sign(&mut self, x: u16, y: u16, mark: Mark) {
        let (sign, ink) = mark.sign();
        self.canvas.put(x, y, sign, ink.bold());
    }

    fn top(&mut self) {
        let app = self.app;
        let (dot, state, ink) = match &app.look {
            _ if app.waking() => (Ink::Pink, "Starting", Ink::Warn),
            Some(Look::Off(_)) => (Ink::Muted, "Not running", Ink::Warn),
            Some(Look::Seen(_)) if app.problems() > 0 => (Ink::Pink, "Needs you", Ink::Warn),
            Some(Look::Silent) => (Ink::Pink, "Not answering", Ink::Warn),
            Some(_) => (Ink::Pink, "Running", Ink::Ok),
            None => (Ink::Muted, "", Ink::Muted),
        };
        self.canvas.put(3, 1, "■", dot);
        let x = self.canvas.put(5, 1, "anima", Ink::Ink.bold());
        self.canvas.put(x + 2, 1, state, ink);
        if let Some(seen) = app.seen() {
            self.canvas
                .right(self.columns - 3, 1, &seen.status.version, Ink::Muted);
        }
        for x in 1..self.columns - 1 {
            self.canvas.put(x, 4, "─", Ink::Line);
        }
        let mut x = 3;
        for (i, (page, name)) in Page::ALL.into_iter().enumerate() {
            let on = app.page == page;
            let (number, letters) = if on {
                (Ink::Pink, Ink::Ink)
            } else {
                (Ink::Muted, Ink::Muted)
            };
            self.canvas.put(x, 3, &(i + 1).to_string(), number);
            let end = self.canvas.put(x + 2, 3, name, letters.bold_if(on));
            if on {
                for x in x..end {
                    self.canvas.put(x, 4, "━", Ink::Pink);
                }
            }
            if app.seen().is_some() {
                self.hits
                    .push((Rect::new(x, 2, end - x, 3), Hit::Page(page)));
            }
            x = end + 4;
        }
    }

    /// The row of keys at the bottom, each of which can be clicked.
    fn keys(&mut self, keys: &[(&str, &str, Option<KeyCode>)]) {
        let y = self.rows - 2;
        let mut x = 3;
        for (key, does, press) in keys {
            let from = x;
            x = self.canvas.put(x, y, key, Ink::Petal.bold());
            x = self.canvas.put(x + 1, y, does, Ink::Muted);
            if let Some(press) = press {
                self.hits
                    .push((Rect::new(from, y - 1, x - from, 3), Hit::Key(*press)));
            }
            x += 3;
        }
    }

    /// What was just done, on the pages that have no place of their own for it.
    fn note(&mut self) {
        if let Some(note) = &self.app.note {
            let ink = if note.good { Ink::Ok } else { Ink::Warn };
            self.canvas
                .put_max(3, self.rows - 3, &note.text, ink, self.columns - 6);
        }
    }

    /// The chosen row: a thin pink frame with dots that flow to the arrow.
    /// Drawn before its words, and the dots after them.
    fn chosen(&mut self, area: Rect) {
        self.canvas.frame(area, Ink::Pink, false);
        self.canvas.put(
            area.right() - 3,
            area.y + area.height / 2,
            "→",
            Ink::Ink.bold(),
        );
    }

    fn stream(&mut self, area: Rect) {
        let words = Rect::new(area.x + 1, area.y + 1, area.width - 5, area.height - 2);
        let to = area.right() - 4;
        // A little air after the words.
        let from = (self.canvas.end(words) + 2).max(to.saturating_sub(16));
        if to > from {
            let dots = Rect::new(from, area.y + 1, to - from, area.height - 2);
            self.canvas.flow(dots, self.time);
        }
    }

    fn plain(&mut self, headline: &str, under: &str) {
        let wide = self.columns - 6;
        self.canvas.put_max(3, 7, headline, Ink::Ink.bold(), wide);
        self.canvas.put_max(3, 9, under, Ink::Sub, wide);
        self.note();
        self.keys(&[
            ("o", "open the app", Some(KeyCode::Char('o'))),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
    }

    fn health(&mut self) {
        let app = self.app;
        let rows = app.rows();
        let problems = app.problems();
        let (wide, y, head) = if self.small {
            (self.columns - 6, 8, 6)
        } else {
            (55, 11, 7)
        };
        let headline = match problems {
            0 => "I’m well.".to_string(),
            1 => "One thing needs you.".to_string(),
            count => format!("{count} things need you."),
        };
        let end = self.canvas.put(3, head, &headline, Ink::Ink.bold());
        let (under, ink) = match &app.note {
            Some(note) if note.good => (note.text.as_str(), Ink::Ok),
            Some(note) => (note.text.as_str(), Ink::Warn),
            None if problems > 0 => ("The rest is fine.", Ink::Muted),
            None => ("Nothing needs you right now.", Ink::Muted),
        };
        if self.small {
            let room = self.columns - 3 - end - 2;
            let x = self.columns - 3 - width(under).min(room);
            self.canvas.put_max(x, head, under, ink, room);
        } else {
            self.canvas.put_max(3, head + 1, under, ink, wide);
        }
        let frame = Rect::new(3, y - 1 + row(app.chosen) * 2, wide, 3);
        let leads = rows
            .get(app.chosen)
            .is_some_and(|row| !matches!(row.leads, Leads::Nowhere));
        if leads {
            self.chosen(frame);
        } else {
            self.canvas.frame(frame, Ink::Pink, false);
        }
        for (i, line) in rows.iter().enumerate() {
            let y = y + row(i) * 2;
            let on = i == app.chosen;
            self.sign(6, y, line.mark);
            let name = if on { Ink::Ink } else { Ink::Sub };
            self.canvas.put(9, y, line.name, name.bold_if(on));
            let ink = match line.mark {
                Mark::Care => Ink::Warn,
                _ if on => Ink::Sub,
                _ => Ink::Muted,
            };
            self.canvas.put_max(24, y, &line.detail, ink, wide - 26);
            self.hits.push((Rect::new(3, y, wide, 1), Hit::Row(i)));
        }
        if leads {
            self.stream(frame);
        }
        if !self.small {
            let card = self.standing(problems);
            self.portrait(1.0, &card);
        }
        let mut keys = vec![("←→", "page", None), ("↑↓", "choose", None)];
        if leads {
            keys.push(("enter", "look closer", Some(KeyCode::Enter)));
        }
        if app.note.as_ref().is_some_and(|note| note.undo.is_some()) {
            keys.push(("u", "undo", Some(KeyCode::Char('u'))));
        }
        keys.extend([
            ("o", "open the app", Some(KeyCode::Char('o'))),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
        self.keys(&keys);
    }

    fn standing(&self, problems: usize) -> Vec<(Ink, String)> {
        let Some(seen) = self.app.seen() else {
            return Vec::new();
        };
        let waiting = match problems {
            0 => (Ink::Ink, "Nothing waiting".to_string()),
            1 => (Ink::Warn, "1 needs you".to_string()),
            count => (Ink::Warn, format!("{count} need you")),
        };
        let runs = &seen.status.runs;
        let jobs = match (runs.running, runs.queued) {
            (0, _) => "No job running".to_string(),
            (running, 0) => format!("{} running", many(running, "job")),
            (running, queued) => format!("{running} running, {queued} next"),
        };
        let mut card = vec![waiting, (Ink::Ink, jobs)];
        if let Some(slow) = &self.app.slow {
            card.push(match &slow.update {
                Some(version) => (Ink::Rose, format!("Update to {version}")),
                None => (Ink::Muted, many(seen.agents.len() as u64, "agent")),
            });
        }
        card
    }

    /// The window with the orb, and the small card in front of it.
    fn portrait(&mut self, gather: f32, card: &[(Ink, String)]) {
        let window = Rect::new(63, 7, 32, 17);
        let (edge, letters, name) = if gather > 0.0 {
            (Ink::Pink, Ink::Rose, "ANIMA")
        } else {
            (Ink::Muted, Ink::Muted, "ASLEEP")
        };
        self.canvas.frame(window, edge, true);
        self.canvas.put(window.x + 2, window.y + 1, "■", edge);
        self.canvas.put(window.x + 4, window.y + 1, name, letters);
        if !card.is_empty() {
            let area = Rect::new(74, 19, 24, 7);
            self.canvas.blank(area);
            self.canvas.frame(area, Ink::Line, false);
            for (i, (ink, text)) in card.iter().enumerate() {
                self.canvas
                    .put_max(area.x + 3, area.y + 2 + row(i), text, *ink, area.width - 5);
            }
        }
        let inside = Rect::new(
            window.x + 1,
            window.y + 1,
            window.width - 2,
            window.height - 2,
        );
        self.canvas.orb(inside, self.time, gather);
    }

    fn problem(&mut self, problem: &Problem) {
        let (wide, y) = if self.small {
            (self.columns - 6, 6)
        } else {
            (55, 8)
        };
        self.canvas
            .put_max(3, y, &problem.title, Ink::Ink.bold(), wide);
        for (i, line) in problem.said.iter().take(3).enumerate() {
            self.canvas.put_max(3, y + 2 + row(i), line, Ink::Sub, wide);
        }
        let list = answers(problem);
        let words = list.iter().map(|answer| answer.words()).collect::<Vec<_>>();
        self.answers(3, y + 6, wide, &words);
        if !self.small {
            self.portrait(1.0, &problem.card);
        }
        self.note();
        self.keys(&[
            ("↑↓", "choose", None),
            ("enter", "do it", Some(KeyCode::Enter)),
            ("esc", "back", Some(KeyCode::Esc)),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
    }

    /// At most two things to do, each with what it means.
    fn answers(&mut self, x: u16, y: u16, wide: u16, list: &[(&str, &str)]) {
        let chosen = self.app.chosen.min(list.len().saturating_sub(1));
        let frame = Rect::new(x, y + row(chosen) * 4, wide, 4);
        self.chosen(frame);
        for (i, (title, detail)) in list.iter().enumerate() {
            let y = y + row(i) * 4;
            let ink = if i == chosen { Ink::Ink } else { Ink::Sub };
            self.canvas.put(x + 3, y + 1, title, ink.bold());
            self.canvas
                .put_max(x + 3, y + 2, detail, Ink::Muted, wide - 9);
            self.hits.push((Rect::new(x, y, wide, 4), Hit::Row(i)));
        }
        self.stream(frame);
    }

    fn usage(&mut self) {
        let app = self.app;
        let y = if self.small { 6 } else { 7 };
        let bar = self.columns - 6;
        let month = app.slow.as_ref().and_then(|slow| slow.month);
        match month {
            Some(month) => {
                let end = self.canvas.put(3, y, &money(month.spent), Ink::Ink.bold());
                let rest = match month.limit {
                    Some(limit) => format!("this month, of your {} limit", money(limit)),
                    None => "this month, and no limit is set".to_string(),
                };
                self.canvas.put(end + 1, y, &rest, Ink::Muted);
            }
            None => {
                self.canvas.put(3, y, "Looking…", Ink::Muted);
            }
        }
        let full = month
            .and_then(|month| {
                let limit = month.limit.filter(|limit| *limit > 0)?;
                let share = month.spent as f64 / limit as f64;
                let cells = (share * f64::from(bar)).round() as u16;
                // Something spent shows as something.
                Some(cells.clamp(u16::from(month.spent > 0), bar))
            })
            .unwrap_or(0);
        for i in 0..bar {
            let (line, ink) = if i < full {
                ("━", Ink::Pink)
            } else {
                ("─", Ink::Line)
            };
            self.canvas.put(3 + i, y + 1, line, ink);
        }
        let mut x = self.columns - 3;
        for period in Period::ALL.into_iter().rev() {
            let name = period.name();
            let on = period == app.period;
            let from = x - width(name);
            let ink = if on { Ink::Rose } else { Ink::Muted };
            self.canvas.put(from, y, name, ink.bold_if(on));
            self.hits
                .push((Rect::new(from, y - 1, x - from, 3), Hit::Period(period)));
            x = from - 3;
        }
        self.spent(y + 4);
        self.note();
        self.keys(&[
            ("←→", "page", None),
            ("t", app.period.next().name(), Some(KeyCode::Char('t'))),
            ("o", "open the app", Some(KeyCode::Char('o'))),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
    }

    /// The bars of the period, and what the tokens went to.
    fn spent(&mut self, top: u16) {
        let app = self.app;
        let end = self.canvas.put(3, top - 1, "Tokens", Ink::Sub.bold());
        self.canvas
            .put(end + 1, top - 1, "the words I read and wrote", Ink::Muted);
        let Some(usage) = app
            .usage
            .as_ref()
            .filter(|usage| usage.period == app.period && !app.usage_failed)
        else {
            let text = if app.usage_failed {
                "I could not read this. I will try again in a minute."
            } else {
                "Looking…"
            };
            self.canvas.put(3, top + 1, text, Ink::Muted);
            return;
        };
        let tall = if self.small { 4 } else { 7 };
        let bars = row(usage.bars.len().max(1));
        let room = (self.columns - 6) / bars;
        let gap = u16::from(room > 3);
        let peak = usage.bars.iter().copied().max().unwrap_or(0).max(1);
        let dots = f32::from(tall * 4);
        for (i, value) in usage.bars.iter().enumerate() {
            let high = (*value as f64 / peak as f64) as f32 * dots;
            // With no cell between the bars, the last dots of each are it.
            let edge = f32::from((room - gap) * 2 - if gap == 0 { 2 } else { 0 });
            let area = Rect::new(3 + row(i) * room, top, room - gap, tall);
            let newest = i == usage.newest;
            self.canvas.dots(
                area,
                |dx, dy| {
                    let up = dots - dy;
                    if dx < edge && up <= high {
                        0.38 + 0.5 * (up / dots)
                    } else {
                        0.0
                    }
                },
                |_| if newest { Ink::Petal } else { Ink::Pink },
            );
        }
        let wide = bars * room;
        let under = top + tall;
        let [first, middle, last] = &usage.labels;
        self.canvas.put(3, under, first, Ink::Muted);
        self.canvas
            .put(wide / 2 + 3 - width(middle) / 2, under, middle, Ink::Muted);
        self.canvas.right(3 + wide, under, last, Ink::Muted);

        let y = under + 2;
        let half = self.columns / 2;
        self.canvas.put(3, y, "By model", Ink::Ink.bold());
        self.canvas
            .put(half + 2, y, "By what it was for", Ink::Ink.bold());
        if usage.models.is_empty() {
            self.canvas.put(3, y + 1, "Nothing yet.", Ink::Muted);
        }
        for (i, (name, totals)) in usage.models.iter().enumerate() {
            let y = y + 1 + row(i);
            self.canvas.put_max(3, y, name, Ink::Sub, half - 26);
            self.canvas
                .right(half - 17, y, &tokens(totals.total_tokens), Ink::Ink);
            let (ink, price) = totals.price();
            self.canvas.right(half - 3, y, &price, ink);
        }
        for (i, (name, count)) in usage.purposes.iter().enumerate() {
            let y = y + 1 + row(i);
            self.canvas.put(half + 2, y, name, Ink::Sub);
            self.canvas
                .right(self.columns - 3, y, &tokens(*count), Ink::Ink);
        }
        if let Some(share) = usage.reused.filter(|_| !self.small) {
            let text = format!("{share}% of what I read was reused, which costs less.");
            self.canvas.put(3, y + 5, &text, Ink::Muted);
        }
    }

    fn available(&mut self) {
        let app = self.app;
        let shelves = app.shelves();
        let (y, left, top, tall) = if self.small {
            (9, 23, 6, 15)
        } else {
            (11, 31, 7, 18)
        };
        self.canvas.put(3, top, "What I can use", Ink::Ink.bold());
        if !self.small {
            self.canvas
                .put(3, top + 1, "And what is not set up yet.", Ink::Muted);
        }
        let frame = Rect::new(3, y - 1 + row(app.chosen) * 2, left, 3);
        self.chosen(frame);
        for (i, shelf) in shelves.iter().enumerate() {
            let y = y + row(i) * 2;
            let on = i == app.chosen;
            let ink = if on { Ink::Ink } else { Ink::Sub };
            self.canvas.put(6, y, shelf.name, ink.bold_if(on));
            let ready = shelf
                .items
                .iter()
                .filter(|item| item.mark == Mark::Fine)
                .count();
            if !on && shelf.name != "Limits" && !shelf.items.is_empty() {
                self.canvas
                    .right(left - 1, y, &ready.to_string(), Ink::Muted);
            }
            self.hits.push((Rect::new(3, y, left, 1), Hit::Row(i)));
        }
        self.stream(frame);
        let x = left + 6;
        if let Some(shelf) = shelves.get(app.chosen) {
            self.shelf(shelf, Rect::new(x, top, self.columns - x - 3, tall));
        }
        self.note();
        let mut keys = vec![("←→", "page", None), ("↑↓", "choose", None)];
        if app.chosen == 0 {
            keys.push(("t", "test", Some(KeyCode::Char('t'))));
        }
        keys.extend([
            ("o", "open the app", Some(KeyCode::Char('o'))),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
        self.keys(&keys);
    }

    fn shelf(&mut self, shelf: &Shelf, area: Rect) {
        self.canvas.frame(area, Ink::Pink, true);
        let x = area.x + 3;
        self.canvas.put(x, area.y + 2, "■", Ink::Pink);
        self.canvas
            .put(x + 2, area.y + 2, &shelf.name.to_uppercase(), Ink::Rose);
        // Rows from the title to the hint. A long list loses its air first,
        // then its end.
        let room = usize::from(area.height - 7);
        let step = if shelf.items.len() * 2 <= room + 1 {
            2
        } else {
            1
        };
        let fits = if shelf.items.len() * usize::from(step) <= room + 1 {
            shelf.items.len()
        } else {
            room - 1
        };
        let plain = shelf.name == "Limits";
        let end = area.right() - 3;
        for (i, item) in shelf.items.iter().take(fits).enumerate() {
            let y = area.y + 4 + row(i) * step;
            let indent = if plain { 0 } else { 3 };
            if !plain {
                self.sign(x, y, item.mark);
            }
            let test = self
                .app
                .tests
                .iter()
                .find(|(model, _)| Some(model) == item.test.as_ref())
                .map(|(_, test)| test);
            let (detail, ink) = match (test, item.mark) {
                (Some(Tested::Waiting), _) => ("Asking…".to_string(), Ink::Muted),
                (Some(Tested::Answered(ms)), _) => {
                    (format!("Answered in {:.1}s", *ms as f64 / 1000.0), Ink::Ok)
                }
                (Some(Tested::Failed), _) => ("Did not answer".to_string(), Ink::Warn),
                (None, Mark::Care) => (item.detail.clone(), Ink::Warn),
                (None, Mark::Off) => (item.detail.clone(), Ink::Muted),
                (None, _) => (item.detail.clone(), Ink::Sub),
            };
            let ink_name = if item.mark == Mark::Off {
                Ink::Muted
            } else {
                Ink::Ink
            };
            let from = end.saturating_sub(width(&detail));
            self.canvas.put_max(
                x + indent,
                y,
                &item.name,
                ink_name,
                from.saturating_sub(x + indent + 2),
            );
            self.canvas.put(from, y, &detail, ink);
        }
        if shelf.items.is_empty() {
            self.canvas.put(x, area.y + 4, shelf.empty, Ink::Muted);
        }
        if let Some(more) = shelf.items.len().checked_sub(fits).filter(|more| *more > 0) {
            let y = area.y + 4 + row(fits) * step;
            self.canvas
                .put(x, y, &format!("And {more} more in the app."), Ink::Muted);
        }
        self.canvas.put_max(
            x,
            area.bottom() - 2 - u16::from(!self.small),
            shelf.hint,
            Ink::Muted,
            area.width - 6,
        );
    }

    fn activity(&mut self) {
        let app = self.app;
        let y = if self.small { 6 } else { 7 };
        self.canvas.put(3, y, "Now", Ink::Ink.bold());
        // Room for four; the last line may stand for the rest.
        const AGENTS: usize = 4;
        let mut work = app.work.clone().unwrap_or_default();
        work.sort_by_key(|one| std::cmp::Reverse(one.mark));
        let more = if work.len() > AGENTS {
            work.len() - (AGENTS - 1)
        } else {
            0
        };
        work.truncate(work.len() - more);
        for (i, one) in work.iter().enumerate() {
            let y = y + 1 + row(i);
            self.sign(4, y, one.mark);
            self.canvas.put_max(7, y, &one.name, Ink::Ink, 14);
            let (state, ink) = match one.mark {
                Mark::Care => ("Needs you", Ink::Warn),
                Mark::Working => ("Working", Ink::Rose),
                Mark::Fine | Mark::Off => ("Ready", Ink::Ok),
            };
            self.canvas.put(22, y, state, ink);
            self.canvas
                .put_max(34, y, &one.detail, Ink::Muted, self.columns - 45);
            if let Some(since) = one.since_ms {
                let seconds = app.clock.ms().saturating_sub(since) / 1000;
                let time = match seconds {
                    0..3_600 => format!("{}:{:02}", seconds / 60, seconds % 60),
                    _ => format!(
                        "{}:{:02}:{:02}",
                        seconds / 3_600,
                        seconds / 60 % 60,
                        seconds % 60
                    ),
                };
                self.canvas.right(self.columns - 3, y, &time, Ink::Sub);
            }
        }
        if more > 0 {
            let text = format!("And {more} more in the app.");
            self.canvas.put(7, y + 4, &text, Ink::Muted);
        }
        if work.is_empty() {
            let text = match app.work {
                Some(_) => "No agent yet. Make one in the app.",
                None => "Looking…",
            };
            self.canvas.put(4, y + 1, text, Ink::Muted);
        }
        self.log(y + 6);
        self.note();
        let (filter, hold) = (
            if app.only_problems {
                "everything"
            } else {
                "problems only"
            },
            if app.held { "go on" } else { "hold still" },
        );
        self.keys(&[
            ("←→", "page", None),
            ("e", filter, Some(KeyCode::Char('e'))),
            ("space", hold, Some(KeyCode::Char(' '))),
            ("o", "open the app", Some(KeyCode::Char('o'))),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
    }

    fn log(&mut self, y: u16) {
        let app = self.app;
        let end = self.canvas.put(3, y, "Log", Ink::Ink.bold());
        let (state, ink) = match (app.held, app.only_problems) {
            (true, _) => ("held still", Ink::Warn),
            (false, true) => ("problems only", Ink::Muted),
            (false, false) => ("live", Ink::Muted),
        };
        self.canvas.put(end + 2, y, state, ink);
        let room = usize::from(self.rows - 4 - y - 1);
        let shown = &app.log[app.log.len().saturating_sub(room)..];
        if shown.is_empty() {
            let text = match (app.log_read, app.only_problems) {
                (false, _) => "Looking…",
                (true, true) => "No problem so far.",
                (true, false) => "Quiet so far.",
            };
            self.canvas.put(3, y + 1, text, Ink::Muted);
        }
        for (i, line) in shown.iter().enumerate() {
            let y = y + 1 + row(i);
            self.canvas
                .right(8, y, &app.clock.time(line.at), Ink::Muted);
            let mark = line.mark();
            if let Some(ink) = mark {
                self.canvas.put(10, y, "!", ink.bold());
            }
            self.canvas.put_max(
                12,
                y,
                &line.message,
                mark.unwrap_or(Ink::Sub),
                self.columns - 15,
            );
        }
    }

    fn stopped(&mut self) {
        let app = self.app;
        let (wide, y) = if self.small {
            (self.columns - 6, 6)
        } else {
            (55, 8)
        };
        let waking = app.waking();
        let headline = if waking {
            "Waking up…"
        } else {
            "I’m not running."
        };
        self.canvas.put(3, y, headline, Ink::Ink.bold());
        self.canvas.put(
            3,
            y + 2,
            "Your chats and files are safe on this computer.",
            Ink::Sub,
        );
        if let (Some(Look::Off(Some(why))), false) = (&app.look, waking) {
            self.canvas.put_max(3, y + 3, why, Ink::Warn, wide);
        }
        if !waking {
            self.answers(
                3,
                y + 5,
                wide,
                &[
                    ("Start Anima", "It takes a few seconds."),
                    ("See what happened", "Read the end of the last log."),
                ],
            );
        }
        match &app.ending {
            Some(lines) if !waking => self.ending(lines, y),
            _ if !self.small => self.portrait(app.gathered(), &[]),
            _ => {}
        }
        self.keys(&[
            ("↑↓", "choose", None),
            ("enter", "do it", Some(KeyCode::Enter)),
            ("q", "close", Some(KeyCode::Char('q'))),
        ]);
    }

    /// The end of the last log, newest last.
    fn ending(&mut self, lines: &[String], y: u16) {
        let none = ["There is no log yet.".to_string()];
        let lines = if lines.is_empty() { &none[..] } else { lines };
        if self.small {
            let last = &lines[lines.len().saturating_sub(2)..];
            for (i, line) in last.iter().enumerate() {
                self.canvas
                    .put_max(3, y + 13 + row(i), line, Ink::Sub, self.columns - 6);
            }
            return;
        }
        let window = Rect::new(61, 7, 36, 17);
        self.canvas.frame(window, Ink::Line, false);
        let wide = usize::from(window.width - 6);
        let wrapped = lines
            .iter()
            .flat_map(|line| wrap(line, wide))
            .collect::<Vec<_>>();
        let room = usize::from(window.height - 4);
        let last = &wrapped[wrapped.len().saturating_sub(room)..];
        for (i, line) in last.iter().enumerate() {
            self.canvas
                .put(window.x + 3, window.y + 2 + row(i), line, Ink::Sub);
        }
    }
}

/// `text` in lines of at most `wide` cells, broken between words.
fn wrap(text: &str, wide: usize) -> Vec<String> {
    let mut lines = vec![String::new()];
    for word in text.split_whitespace() {
        let line = lines.last_mut().expect("one line at least");
        if line.is_empty() {
            line.push_str(word);
        } else if usize::from(width(line)) + 1 + usize::from(width(word)) <= wide {
            line.push(' ');
            line.push_str(word);
        } else {
            lines.push(format!("  {word}"));
        }
    }
    lines
}

/// A short list's index as a row on the screen.
fn row(index: usize) -> u16 {
    u16::try_from(index).unwrap_or(u16::MAX / 8)
}

#[cfg(test)]
mod tests {
    use ratatui::buffer::Buffer;
    use ratatui::layout::Position;
    use serde_json::json;

    use super::super::app::tests::{key, open, troubled};
    use super::super::app::{Ask, News};
    use super::super::data::tests::{clock, well};
    use super::super::data::{LogLine, Skill, Stock, Tool, Usage, Work};
    use super::*;

    const SIZES: [(u16, u16); 2] = [FULL, SMALL];

    fn shown(app: &App, (columns, rows): (u16, u16)) -> (String, Hits) {
        let mut canvas = Canvas::new(columns, rows, true);
        let hits = draw(app, &mut canvas);
        let mut buffer = Buffer::empty(Rect::new(0, 0, columns, rows));
        canvas.copy_to(&mut buffer, 0, 0);
        let text = (0..rows)
            .map(|y| {
                let line: String = (0..columns).map(|x| buffer[(x, y)].symbol()).collect();
                line.trim_end().to_string()
            })
            .collect::<Vec<_>>()
            .join("\n");
        (text, hits)
    }

    fn has(app: &App, words: &[&str]) {
        for size in SIZES {
            let (text, _) = shown(app, size);
            for word in words {
                assert!(text.contains(word), "{word:?} is missing from\n{text}");
            }
        }
    }

    #[test]
    fn health_says_all_is_well() {
        let app = open(well());
        has(
            &app,
            &[
                "I’m well.",
                "Running for 3 days",
                "$9.41 of $20.00",
                "open the app",
            ],
        );
        assert!(shown(&app, FULL).0.contains("1 job running"));
    }

    #[test]
    fn a_line_with_nothing_behind_it_has_no_arrow() {
        let mut app = open(well());
        has(&app, &["→ │", "look closer"]);
        app.chosen = 2;
        for size in SIZES {
            let (text, _) = shown(&app, size);
            assert!(!text.contains("→ │"), "{text}");
            assert!(!text.contains("look closer"), "{text}");
        }
    }

    #[test]
    fn a_problem_is_said_first_and_has_two_answers() {
        let mut app = troubled();
        has(
            &app,
            &["Needs you", "One thing needs you.", "1 keeps failing"],
        );
        key(&mut app, KeyCode::Enter);
        has(
            &app,
            &[
                "Friday print report keeps failing",
                "It failed 3 times in a row, last today at 7:00.",
                "Pause it",
                "Open it in the app",
            ],
        );
    }

    #[test]
    fn a_click_does_what_it_is_on() {
        let mut app = troubled();
        let (_, hits) = shown(&app, FULL);
        app.click(Position::new(30, 19), &hits);
        assert!(app.problem().is_some());
        let (_, hits) = shown(&app, FULL);
        assert_eq!(app.click(Position::new(10, 19), &hits), Some(Ask::Open));
        app.click(Position::new(16, 3), &hits);
        assert_eq!(app.page, Page::Usage);
        // Nothing is there.
        let (_, hits) = shown(&app, FULL);
        assert_eq!(app.click(Position::new(99, 29), &hits), None);
    }

    #[test]
    fn usage_shows_bars_models_and_purposes() {
        let mut app = open(well());
        key(&mut app, KeyCode::Char('2'));
        has(
            &app,
            &["$9.41 this month, of your $20.00 limit", "Looking…"],
        );
        let summary = |key: &str| {
            serde_json::from_value(json!({
                "totals": {"promptTokens": 100, "cachedPromptTokens": 64, "totalTokens": 120},
                "groups": [{"key": key, "totals": {"totalTokens": 12_400, "subscriptionCalls": 1}}],
            }))
            .unwrap()
        };
        let usage = Usage::new(
            Period::Month,
            (1..=30).collect(),
            summary("chatgpt/gpt-5"),
            summary("chat"),
            &clock(),
        );
        app.hear(News::Usage(Some(Box::new(usage))));
        has(
            &app,
            &["gpt-5", "12k", "In your plan", "Chats", "17 Dec", "Today"],
        );
        let (text, _) = shown(&app, FULL);
        assert!(text.contains("64% of what I read was reused"));
        // The bars grow toward today.
        let dots = |y| text.lines().nth(y).unwrap().matches(' ').count();
        assert!(dots(11) > dots(17), "{text}");
        key(&mut app, KeyCode::Char('t'));
        has(&app, &["Looking…"]);
    }

    #[test]
    fn a_long_list_ends_with_how_many_more_there_are() {
        let mut app = open(well());
        key(&mut app, KeyCode::Char('3'));
        has(&app, &["What I can use", "gemma3:12b", "Ollama", "OpenAI"]);
        app.hear(News::Stock(Some(Stock {
            tools: vec![Tool {
                category: "workspace".into(),
            }],
            skills: (0..20)
                .map(|i| Skill {
                    name: format!("Skill {i}"),
                    enabled: true,
                    status: "active".into(),
                    last_used_at_ms: None,
                })
                .collect(),
        })));
        for _ in 0..3 {
            key(&mut app, KeyCode::Down);
        }
        for (size, more) in SIZES.into_iter().zip(["And 10 more", "And 13 more"]) {
            let (text, _) = shown(&app, size);
            assert!(text.contains("Never used") && text.contains(more), "{text}");
            assert!(text.contains("Teach me one in chat"), "{text}");
        }
    }

    #[test]
    fn activity_shows_the_agents_and_the_log() {
        let mut app = open(well());
        key(&mut app, KeyCode::Char('4'));
        let work = |name: &str, mark| Work {
            name: name.into(),
            mark,
            detail: "Comparing printer quotes".into(),
            since_ms: (mark == Mark::Working).then(|| clock().ms() - 62_000),
        };
        let mut all = vec![work("Scout", Mark::Fine); 5];
        all.push(work("Anima", Mark::Working));
        app.hear(News::Work(all));
        app.tick(clock(), 0.1);
        app.hear(News::Log {
            problems: false,
            lines: vec![LogLine {
                seq: 1,
                at: clock().ms(),
                level: "warn".into(),
                target: "anima_daemon".into(),
                message: "Telegram went quiet\u{1b}[31m".into(),
            }],
            newest: 1,
        });
        has(
            &app,
            &[
                "Working",
                "1:02",
                "And 3 more",
                "10:00  ! Telegram went quiet[31m",
            ],
        );
    }

    #[test]
    fn a_stopped_anima_offers_to_start() {
        let mut app = App::new(clock(), true);
        has(&app, &["Looking…"]);
        app.hear(News::Look(Look::Off(Some("The port is taken.".into()))));
        has(
            &app,
            &[
                "Not running",
                "The port is taken.",
                "Start Anima",
                "See what happened",
            ],
        );
        app.hear(News::Ending(vec![
            "one two".into(),
            "the last words".into(),
        ]));
        has(&app, &["the last words"]);
        key(&mut app, KeyCode::Enter);
        has(&app, &["Waking up…"]);
        app.hear(News::Look(Look::Seen(Box::new(well()))));
        app.hear(News::Look(Look::Locked));
        has(&app, &["I can’t look inside from here."]);
    }

    #[test]
    fn nothing_reaches_past_the_edge_of_its_window() {
        let mut seen = well();
        seen.agents[0].name = "A name that goes on and on ".repeat(6);
        seen.agents[0].config.model = "x".repeat(200);
        let mut app = open(seen);
        for page in ['1', '2', '3', '4'] {
            key(&mut app, KeyCode::Char(page));
            for size in SIZES {
                let (text, _) = shown(&app, size);
                assert!(
                    text.lines()
                        .all(|line| line.chars().count() <= usize::from(size.0) - 1),
                    "{text}"
                );
            }
        }
    }

    #[test]
    fn lines_break_between_words() {
        assert_eq!(wrap("one two three", 8), ["one two", "  three"]);
        assert_eq!(wrap("", 8), [""]);
    }
}
