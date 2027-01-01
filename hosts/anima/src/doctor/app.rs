//! What the screen shows and what each key does. It asks for work and is told
//! the outcome; it never waits, so the screen keeps moving.

use ratatui::crossterm::event::{KeyCode, KeyModifiers};
use ratatui::layout::{Position, Rect};

use super::data::{
    rows, shelves, Leads, LogLine, Pausable, Period, Problem, Row, Seen, Shelf, Slow, Stock, Usage,
    Work,
};
use super::words::Clock;

/// Seconds between looks at the server.
const LOOK_EVERY: f64 = 5.0;
const SLOW_EVERY: f64 = 60.0;
const WORK_EVERY: f64 = 3.0;
const LOG_EVERY: f64 = 1.5;
/// How many log lines are kept.
const LOG_LINES: usize = 300;
/// Looks that may fail in a row before the screen says so.
const PATIENCE: u32 = 3;
/// How long the orb takes to gather.
const GATHER: f64 = 2.2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Health,
    Usage,
    Available,
    Activity,
}

impl Page {
    pub const ALL: [(Self, &'static str); 4] = [
        (Self::Health, "Health"),
        (Self::Usage, "Usage"),
        (Self::Available, "Available"),
        (Self::Activity, "Activity"),
    ];
}

/// Work for the background.
#[derive(Clone, Debug, PartialEq)]
pub enum Ask {
    Look,
    Slow,
    Usage(Period),
    Stock,
    Work,
    /// Log lines after this one.
    Log {
        after: u64,
        problems: bool,
    },
    Test(Vec<(String, String)>),
    /// Turns an automation on or off.
    Switch {
        automation: Pausable,
        on: bool,
    },
    Open,
    Start,
    /// The end of the last log.
    Ending,
}

/// What a look found.
#[derive(Debug)]
pub enum Look {
    Seen(Box<Seen>),
    /// It runs, but does not accept this computer's key.
    Locked,
    /// It runs, but did not answer well.
    Silent,
    Waking,
    /// Not running, and why if that is known.
    Off(Option<String>),
}

#[derive(Debug)]
pub enum News {
    Look(Look),
    Slow(Slow),
    Usage(Option<Box<Usage>>),
    Stock(Option<Stock>),
    Work(Vec<Work>),
    Log {
        problems: bool,
        lines: Vec<LogLine>,
        newest: u64,
    },
    Tested((String, String), Tested),
    Switched {
        automation: Pausable,
        on: bool,
        done: bool,
    },
    /// Nothing to say unless it went wrong.
    Opened(Result<(), String>),
    Started(Result<(), String>),
    Ending(Vec<String>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tested {
    Waiting,
    Answered(u64),
    Failed,
}

/// A line under the headline about what was just done.
#[derive(Clone, Debug)]
pub struct Note {
    pub text: String,
    pub good: bool,
    pub undo: Option<Pausable>,
}

/// What a click on part of the screen does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hit {
    Page(Page),
    /// Chooses a row, and follows it where rows lead somewhere.
    Row(usize),
    Period(Period),
    Key(KeyCode),
}

pub struct App {
    pub clock: Clock,
    /// Seconds since the screen opened.
    pub time: f64,
    /// Hold every picture still.
    pub still: bool,
    pub page: Page,
    /// The health row whose problem is open.
    pub open_row: Option<usize>,
    pub chosen: usize,
    pub look: Option<Look>,
    pub slow: Option<Slow>,
    pub usage: Option<Usage>,
    pub usage_failed: bool,
    pub period: Period,
    pub stock: Option<Stock>,
    pub tests: Vec<((String, String), Tested)>,
    pub work: Option<Vec<Work>>,
    pub log: Vec<LogLine>,
    pub log_read: bool,
    pub only_problems: bool,
    pub held: bool,
    pub note: Option<Note>,
    /// When starting Anima began.
    pub starting: Option<f64>,
    pub ending: Option<Vec<String>>,
    pub done: bool,
    newest: u64,
    misses: u32,
    /// Whether the owner has moved since the screen opened.
    touched: bool,
    due: Due,
}

/// When each thing is looked at next; infinity while an answer is awaited.
struct Due {
    look: f64,
    slow: f64,
    usage: f64,
    stock: f64,
    work: f64,
    log: f64,
}

impl App {
    pub fn new(clock: Clock, still: bool) -> Self {
        Self {
            clock,
            time: 0.0,
            still,
            page: Page::Health,
            open_row: None,
            chosen: 0,
            look: None,
            slow: None,
            usage: None,
            usage_failed: false,
            period: Period::Month,
            stock: None,
            tests: Vec::new(),
            work: None,
            log: Vec::new(),
            log_read: false,
            only_problems: false,
            held: false,
            note: None,
            starting: None,
            ending: None,
            done: false,
            newest: 0,
            misses: 0,
            touched: false,
            due: Due {
                look: 0.0,
                slow: 0.0,
                usage: 0.0,
                stock: 0.0,
                work: 0.0,
                log: 0.0,
            },
        }
    }

    pub fn seen(&self) -> Option<&Seen> {
        match &self.look {
            Some(Look::Seen(seen)) => Some(seen),
            _ => None,
        }
    }

    /// Whether the page for a stopped Anima is shown.
    pub fn off(&self) -> bool {
        self.starting.is_some() || matches!(self.look, Some(Look::Off(_) | Look::Waking))
    }

    pub fn waking(&self) -> bool {
        self.starting.is_some() || matches!(self.look, Some(Look::Waking))
    }

    /// How far the orb has gathered while Anima starts, from 0 to 1.
    pub fn gathered(&self) -> f32 {
        match self.starting {
            Some(_) if self.still => 1.0,
            Some(since) => ((self.time - since) / GATHER).clamp(0.05, 1.0) as f32,
            None if self.waking() => 1.0,
            None => 0.0,
        }
    }

    pub fn rows(&self) -> Vec<Row> {
        self.seen()
            .map(|seen| rows(seen, self.slow.as_ref(), &self.clock))
            .unwrap_or_default()
    }

    pub fn problems(&self) -> usize {
        self.rows()
            .iter()
            .filter(|row| row.problem().is_some())
            .count()
    }

    /// The problem that is open, while it lasts.
    pub fn problem(&self) -> Option<Problem> {
        let row = self.rows().into_iter().nth(self.open_row?)?;
        row.problem().cloned()
    }

    pub fn shelves(&self) -> Vec<Shelf> {
        self.seen()
            .map(|seen| shelves(seen, self.slow.as_ref(), self.stock.as_ref(), &self.clock))
            .unwrap_or_default()
    }

    /// Time passed: what should be looked at now.
    pub fn tick(&mut self, clock: Clock, passed: f64) -> Vec<Ask> {
        self.clock = clock;
        self.time += passed;
        let now = self.time;
        let mut asks = Vec::new();
        let mut due = |at: &mut f64, ask: Ask| {
            if now >= *at {
                *at = f64::INFINITY;
                asks.push(ask);
            }
        };
        due(&mut self.due.look, Ask::Look);
        if matches!(self.look, Some(Look::Seen(_))) {
            due(&mut self.due.slow, Ask::Slow);
            match self.page {
                Page::Health => {}
                Page::Usage => due(&mut self.due.usage, Ask::Usage(self.period)),
                Page::Available => due(&mut self.due.stock, Ask::Stock),
                Page::Activity => {
                    due(&mut self.due.work, Ask::Work);
                    if !self.held {
                        let log = Ask::Log {
                            after: self.newest,
                            problems: self.only_problems,
                        };
                        due(&mut self.due.log, log);
                    }
                }
            }
        }
        asks
    }

    pub fn hear(&mut self, news: News) {
        match news {
            News::Look(look) => self.looked(look),
            News::Slow(slow) => {
                self.slow = Some(slow);
                self.due.slow = self.time + SLOW_EVERY;
                self.point_at_problem();
            }
            News::Usage(found) => {
                // The owner may have moved on to another period.
                if found
                    .as_ref()
                    .is_some_and(|usage| usage.period != self.period)
                {
                    return;
                }
                self.due.usage = self.time + SLOW_EVERY;
                self.usage_failed = found.is_none();
                if let Some(usage) = found {
                    self.usage = Some(*usage);
                }
            }
            News::Stock(found) => {
                self.due.stock = self.time + SLOW_EVERY;
                self.stock = found.or(self.stock.take());
            }
            News::Work(work) => {
                self.work = Some(work);
                self.due.work = self.time + WORK_EVERY;
            }
            News::Log {
                problems,
                lines,
                newest,
            } => self.read_log(problems, lines, newest),
            News::Tested(model, outcome) => {
                if let Some(test) = self.tests.iter_mut().find(|(one, _)| *one == model) {
                    test.1 = outcome;
                }
            }
            News::Switched {
                automation,
                on,
                done,
            } => self.switched(automation, on, done),
            News::Opened(outcome) => {
                if let Err(error) = outcome {
                    self.say(error, false);
                }
            }
            News::Started(outcome) => {
                // A start that worked is over once a look has seen it.
                self.due.look = self.time;
                if let Err(error) = outcome {
                    self.starting = None;
                    self.look = Some(Look::Off(Some(error)));
                }
            }
            News::Ending(lines) => self.ending = Some(lines),
        }
    }

    fn looked(&mut self, look: Look) {
        self.due.look = self.time + LOOK_EVERY;
        // While Anima starts, only its first answer counts.
        if self.starting.is_some() && !matches!(look, Look::Seen(_)) {
            self.due.look = self.time + 1.0;
            return;
        }
        // One slow answer is no reason to take the page away.
        if matches!(look, Look::Silent) && self.seen().is_some() {
            self.misses += 1;
            if self.misses < PATIENCE {
                return;
            }
        }
        self.misses = 0;
        let was_off = self.off();
        self.look = Some(look);
        self.starting = None;
        if self.off() != was_off {
            self.page = Page::Health;
            self.open_row = None;
            self.chosen = 0;
            self.ending = None;
            self.touched = false;
            self.note = None;
            self.slow = None;
            self.newest = 0;
            self.log.clear();
            self.log_read = false;
            self.due.slow = self.time;
        }
        if self.open_row.is_some() && self.problem().is_none() {
            self.back();
        }
        self.point_at_problem();
    }

    /// Until a key is pressed, the first problem is the chosen row.
    fn point_at_problem(&mut self) {
        if self.touched || self.page != Page::Health || self.open_row.is_some() {
            return;
        }
        if let Some(row) = self.rows().iter().position(|row| row.problem().is_some()) {
            self.chosen = row;
        }
    }

    fn read_log(&mut self, problems: bool, lines: Vec<LogLine>, newest: u64) {
        self.due.log = self.time + LOG_EVERY;
        if problems != self.only_problems {
            self.due.log = self.time;
            return;
        }
        // The server started again, and counts from the beginning.
        if newest < self.newest {
            self.restart_log();
            return;
        }
        self.newest = newest;
        self.log_read = true;
        self.log
            .extend(lines.into_iter().filter(LogLine::worth_reading));
        let extra = self.log.len().saturating_sub(LOG_LINES);
        self.log.drain(..extra);
    }

    fn restart_log(&mut self) {
        self.log.clear();
        self.log_read = false;
        self.newest = 0;
        // An answer on its way is for the old list, and is dropped then.
        if self.due.log.is_finite() {
            self.due.log = self.time;
        }
    }

    fn switched(&mut self, automation: Pausable, on: bool, done: bool) {
        self.due.look = self.time;
        let name = automation.name.clone();
        if !done {
            let verb = if on { "turn on" } else { "pause" };
            self.say(
                format!("I could not {verb} {name}. Try it in the app."),
                false,
            );
            return;
        }
        // Show it at once; the next look confirms it.
        if let Some(Look::Seen(seen)) = &mut self.look {
            for one in &mut seen.automations {
                if one.id == automation.id && one.enabled != on {
                    one.enabled = on;
                    let enabled = &mut seen.status.automations.enabled;
                    *enabled = if on {
                        *enabled + 1
                    } else {
                        enabled.saturating_sub(1)
                    };
                }
            }
        }
        if self.open_row.is_some() {
            self.back();
        }
        self.note = Some(Note {
            text: format!("{} {name}.", if on { "Turned on" } else { "Paused" }),
            good: true,
            undo: (!on).then_some(automation),
        });
    }

    fn say(&mut self, text: String, good: bool) {
        self.note = Some(Note {
            text,
            good,
            undo: None,
        });
    }

    /// Back from a problem to its row.
    fn back(&mut self) {
        self.chosen = self.open_row.take().unwrap_or(0);
    }

    fn go(&mut self, page: Page) {
        self.page = page;
        self.open_row = None;
        self.chosen = 0;
        self.note = None;
        // What is shown may be old; look again now.
        for due in [
            &mut self.due.usage,
            &mut self.due.stock,
            &mut self.due.work,
            &mut self.due.log,
        ] {
            if due.is_finite() {
                *due = self.time;
            }
        }
    }

    /// How many rows can be chosen on this page.
    fn choices(&self) -> usize {
        if self.off() {
            return if self.waking() { 0 } else { 2 };
        }
        match self.page {
            Page::Health => match self.problem() {
                Some(problem) => answers(&problem).len(),
                None => self.rows().len(),
            },
            Page::Available => self.shelves().len(),
            Page::Usage | Page::Activity => 0,
        }
    }

    pub fn press(&mut self, key: KeyCode, modifiers: KeyModifiers) -> Option<Ask> {
        self.touched = true;
        if modifiers.intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) {
            self.done |= key == KeyCode::Char('c');
            return None;
        }
        match key {
            KeyCode::Char('q') => self.done = true,
            KeyCode::Up | KeyCode::Down => {
                let count = self.choices();
                if count > 0 {
                    let by = if key == KeyCode::Down { 1 } else { count - 1 };
                    self.chosen = (self.chosen + by) % count;
                }
            }
            KeyCode::Enter => return self.enter(),
            _ if self.off() => {}
            KeyCode::Esc if self.open_row.is_some() => self.back(),
            KeyCode::Left | KeyCode::Right if self.seen().is_some() => {
                let here = Page::ALL
                    .iter()
                    .position(|(page, _)| *page == self.page)
                    .unwrap_or(0);
                let by = if key == KeyCode::Right { 1 } else { 3 };
                self.go(Page::ALL[(here + by) % 4].0);
            }
            KeyCode::Char(digit @ '1'..='4') if self.seen().is_some() => {
                self.go(Page::ALL[digit as usize - '1' as usize].0);
            }
            KeyCode::Char('o') => return Some(Ask::Open),
            KeyCode::Char('u') => {
                let automation = self.note.take()?.undo?;
                return Some(Ask::Switch {
                    automation,
                    on: true,
                });
            }
            KeyCode::Char('t') if self.page == Page::Usage => {
                self.show_period(self.period.next());
            }
            KeyCode::Char('t') if self.page == Page::Available && self.chosen == 0 => {
                return self.test();
            }
            KeyCode::Char('e') if self.page == Page::Activity => {
                self.only_problems = !self.only_problems;
                self.held = false;
                self.restart_log();
            }
            KeyCode::Char(' ') if self.page == Page::Activity => self.held = !self.held,
            _ => {}
        }
        None
    }

    fn show_period(&mut self, period: Period) {
        self.period = period;
        self.usage_failed = false;
        self.due.usage = self.time;
    }

    fn test(&mut self) -> Option<Ask> {
        if self.tests.iter().any(|(_, test)| *test == Tested::Waiting) {
            return None;
        }
        let models = self
            .shelves()
            .first()?
            .items
            .iter()
            .filter_map(|item| item.test.clone())
            .collect::<Vec<_>>();
        self.tests = models
            .iter()
            .map(|model| (model.clone(), Tested::Waiting))
            .collect();
        (!models.is_empty()).then_some(Ask::Test(models))
    }

    fn enter(&mut self) -> Option<Ask> {
        if self.waking() {
            return None;
        }
        if self.off() {
            if self.chosen == 0 {
                self.starting = Some(self.time);
                self.ending = None;
                return Some(Ask::Start);
            }
            if self.ending.take().is_some() {
                return None;
            }
            return Some(Ask::Ending);
        }
        if self.page != Page::Health {
            return None;
        }
        if let Some(problem) = self.problem() {
            return match answers(&problem).get(self.chosen)? {
                Answer::Pause(automation) => Some(Ask::Switch {
                    automation: automation.clone(),
                    on: false,
                }),
                Answer::Open => Some(Ask::Open),
            };
        }
        match self.rows().into_iter().nth(self.chosen)?.leads {
            Leads::Nowhere => {}
            Leads::Activity => self.go(Page::Activity),
            Leads::Usage => self.go(Page::Usage),
            Leads::Available(shelf) => {
                self.go(Page::Available);
                self.chosen = shelf;
            }
            Leads::Problem(_) => {
                self.open_row = Some(self.chosen);
                self.chosen = 0;
                self.note = None;
            }
        }
        None
    }

    /// A click at `at`, on a screen whose parts were `hits`.
    pub fn click(&mut self, at: Position, hits: &[(Rect, Hit)]) -> Option<Ask> {
        let (_, hit) = hits.iter().rev().find(|(area, _)| area.contains(at))?;
        self.touched = true;
        match *hit {
            Hit::Page(page) => self.go(page),
            Hit::Period(period) => self.show_period(period),
            Hit::Key(key) => return self.press(key, KeyModifiers::NONE),
            Hit::Row(row) => {
                self.chosen = row;
                return self.enter();
            }
        }
        None
    }
}

/// What can be done about a problem.
pub enum Answer {
    Pause(Pausable),
    Open,
}

impl Answer {
    pub fn words(&self) -> (&'static str, &'static str) {
        match self {
            Self::Pause(_) => ("Pause it", "I stop trying until you turn it back on."),
            Self::Open => ("Open it in the app", "See everything and change it there."),
        }
    }
}

pub fn answers(problem: &Problem) -> Vec<Answer> {
    problem
        .pause
        .clone()
        .map(Answer::Pause)
        .into_iter()
        .chain([Answer::Open])
        .collect()
}

#[cfg(test)]
pub mod tests {
    use super::super::data::tests::{clock, failing, slow, well};
    use super::*;

    pub fn open(seen: Seen) -> App {
        let mut app = App::new(clock(), true);
        app.tick(clock(), 0.0);
        app.hear(News::Look(Look::Seen(Box::new(seen))));
        app.hear(News::Slow(slow()));
        app
    }

    pub fn troubled() -> App {
        let mut seen = well();
        seen.automations = vec![failing()];
        open(seen)
    }

    pub fn key(app: &mut App, key: KeyCode) -> Option<Ask> {
        app.press(key, KeyModifiers::NONE)
    }

    #[test]
    fn it_looks_again_only_after_an_answer() {
        let mut app = App::new(clock(), true);
        assert_eq!(app.tick(clock(), 0.0), [Ask::Look]);
        assert_eq!(app.tick(clock(), 60.0), []);
        app.hear(News::Look(Look::Seen(Box::new(well()))));
        assert_eq!(app.tick(clock(), 0.1), [Ask::Slow]);
        assert_eq!(app.tick(clock(), 5.0), [Ask::Look]);
        key(&mut app, KeyCode::Char('2'));
        assert_eq!(app.tick(clock(), 0.1), [Ask::Usage(Period::Month)]);
        key(&mut app, KeyCode::Char('4'));
        assert_eq!(
            app.tick(clock(), 0.1),
            [
                Ask::Work,
                Ask::Log {
                    after: 0,
                    problems: false
                }
            ]
        );
    }

    #[test]
    fn a_failing_automation_is_chosen_paused_and_turned_on_again() {
        let mut app = troubled();
        assert_eq!((app.problems(), app.chosen), (1, 4));
        key(&mut app, KeyCode::Enter);
        assert_eq!(
            app.problem().unwrap().title,
            "Friday print report keeps failing"
        );
        let Some(Ask::Switch { automation, on }) = key(&mut app, KeyCode::Enter) else {
            panic!("no pause");
        };
        assert!(!on);
        app.hear(News::Switched {
            automation: automation.clone(),
            on,
            done: true,
        });
        assert_eq!((app.problems(), app.open_row, app.chosen), (0, None, 4));
        assert_eq!(
            app.note.as_ref().unwrap().text,
            "Paused Friday print report."
        );
        assert_eq!(app.rows()[4].detail, "3 on, 1 paused");
        assert_eq!(
            key(&mut app, KeyCode::Char('u')),
            Some(Ask::Switch {
                automation: automation.clone(),
                on: true
            })
        );
        app.hear(News::Switched {
            automation,
            on: true,
            done: true,
        });
        assert_eq!(app.problems(), 1);
        // There is nothing left to undo.
        assert_eq!(key(&mut app, KeyCode::Char('u')), None);
    }

    #[test]
    fn a_pause_that_did_not_work_says_so() {
        let mut app = troubled();
        key(&mut app, KeyCode::Enter);
        let Some(Ask::Switch { automation, on }) = key(&mut app, KeyCode::Enter) else {
            panic!("no pause");
        };
        app.hear(News::Switched {
            automation,
            on,
            done: false,
        });
        assert_eq!(app.problems(), 1);
        assert!(!app.note.as_ref().unwrap().good);
    }

    #[test]
    fn a_problem_that_goes_away_closes_its_page() {
        let mut app = troubled();
        key(&mut app, KeyCode::Enter);
        app.hear(News::Look(Look::Seen(Box::new(well()))));
        assert_eq!((app.open_row, app.chosen), (None, 4));
    }

    #[test]
    fn one_slow_answer_keeps_the_page() {
        let mut app = open(well());
        app.hear(News::Look(Look::Silent));
        app.hear(News::Look(Look::Silent));
        assert!(app.seen().is_some());
        app.hear(News::Look(Look::Silent));
        assert!(app.seen().is_none());
    }

    #[test]
    fn a_stopped_anima_is_started_from_here() {
        let mut app = App::new(clock(), false);
        app.hear(News::Look(Look::Off(None)));
        assert!(app.off());
        // No other page is there while it is off.
        key(&mut app, KeyCode::Char('2'));
        assert_eq!(app.page, Page::Health);
        key(&mut app, KeyCode::Down);
        assert_eq!(key(&mut app, KeyCode::Enter), Some(Ask::Ending));
        key(&mut app, KeyCode::Up);
        assert_eq!(key(&mut app, KeyCode::Enter), Some(Ask::Start));
        assert_eq!(key(&mut app, KeyCode::Enter), None);
        // Not answering yet is expected now.
        app.hear(News::Look(Look::Off(None)));
        assert!(app.waking());
        app.hear(News::Started(Err("No workspace".into())));
        assert!(!app.waking());
        assert!(matches!(&app.look, Some(Look::Off(Some(why))) if why == "No workspace"));
        key(&mut app, KeyCode::Enter);
        app.hear(News::Started(Ok(())));
        app.hear(News::Look(Look::Seen(Box::new(well()))));
        assert!(!app.off());
    }

    #[test]
    fn the_log_follows_a_restart_and_a_change_of_filter() {
        let line = |seq| LogLine {
            seq,
            level: "warn".into(),
            ..LogLine::default()
        };
        let mut app = open(well());
        key(&mut app, KeyCode::Char('4'));
        app.tick(clock(), 0.1);
        app.hear(News::Log {
            problems: false,
            lines: vec![line(8), line(9)],
            newest: 9,
        });
        assert_eq!(app.log.len(), 2);
        app.hear(News::Log {
            problems: false,
            lines: vec![],
            newest: 3,
        });
        assert!(app.log.is_empty());
        assert!(app.tick(clock(), 0.1).contains(&Ask::Log {
            after: 0,
            problems: false
        }));
        // This answer was asked for before the filter changed.
        key(&mut app, KeyCode::Char('e'));
        app.hear(News::Log {
            problems: false,
            lines: vec![line(4)],
            newest: 4,
        });
        assert!(app.log.is_empty());
        assert!(app.tick(clock(), 0.1).contains(&Ask::Log {
            after: 0,
            problems: true
        }));
    }

    #[test]
    fn models_are_tested_once_at_a_time() {
        let mut app = open(well());
        key(&mut app, KeyCode::Char('3'));
        let model = ("ollama".to_string(), "gemma3:12b".to_string());
        assert_eq!(
            key(&mut app, KeyCode::Char('t')),
            Some(Ask::Test(vec![model.clone()]))
        );
        assert_eq!(key(&mut app, KeyCode::Char('t')), None);
        app.hear(News::Tested(model, Tested::Answered(400)));
        assert_eq!(app.tests[0].1, Tested::Answered(400));
    }

    #[test]
    fn control_c_and_q_close_it() {
        let mut app = open(well());
        app.press(KeyCode::Char('c'), KeyModifiers::CONTROL);
        assert!(app.done);
        let mut app = open(well());
        key(&mut app, KeyCode::Char('q'));
        assert!(app.done);
    }
}
