//! `anima doctor`: a small place to check on Anima from a terminal.
//! Follows `design/phosphor/terminal.html`.

mod app;
mod canvas;
mod data;
mod screens;
mod server;
mod words;

use std::io::{self, IsTerminal};
use std::process::ExitCode;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use ratatui::crossterm::event::{
    self, DisableMouseCapture, EnableMouseCapture, Event, KeyEventKind, MouseButton, MouseEventKind,
};
use ratatui::crossterm::execute;
use ratatui::layout::{Position, Rect};
use ratatui::style::{Color, Style};
use ratatui::{DefaultTerminal, Frame};

use crate::commands::status::{not_running, NOT_RUNNING};
use app::{App, Ask, Look, News};
use canvas::Canvas;
use data::{rows, Mark};
use screens::{Hits, FULL, SMALL};
use server::Server;
use words::Clock;

/// Twelve pictures a second is plenty for a terminal.
const FRAME: Duration = Duration::from_millis(83);
/// The exit code when something needs the owner.
const NEEDS_YOU: u8 = 1;

pub fn doctor(plain: bool, still: bool) -> io::Result<ExitCode> {
    let (paths, cfg) = crate::commands::load()?;
    let server = Server::new(paths, cfg, &std::env::vars().collect())?;
    if plain || !io::stdout().is_terminal() || !io::stdin().is_terminal() {
        return print(&server);
    }
    let mut terminal = open_screen()?;
    let outcome = run(&mut terminal, Arc::new(server), still);
    close_screen();
    outcome.map(|()| ExitCode::SUCCESS)
}

fn open_screen() -> io::Result<DefaultTerminal> {
    // ratatui's own hook gives the screen back on a panic; the mouse is ours.
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        let _ = execute!(io::stdout(), DisableMouseCapture);
        before(panic);
    }));
    let terminal = ratatui::try_init()?;
    if let Err(error) = execute!(io::stdout(), EnableMouseCapture) {
        ratatui::restore();
        return Err(error);
    }
    Ok(terminal)
}

fn close_screen() {
    let _ = execute!(io::stdout(), DisableMouseCapture);
    ratatui::restore();
}

/// Each ask is worked on apart from the screen, which never waits.
fn work(server: &Arc<Server>, tell: &Sender<News>, asks: impl IntoIterator<Item = Ask>) {
    for ask in asks {
        let (server, tell) = (Arc::clone(server), tell.clone());
        thread::spawn(move || {
            server.answer(ask, &|news| {
                // The screen may be closed by now.
                let _ = tell.send(news);
            });
        });
    }
}

fn run(terminal: &mut DefaultTerminal, server: Arc<Server>, still: bool) -> io::Result<()> {
    let (tell, heard): (Sender<News>, Receiver<News>) = mpsc::channel();
    let mut app = App::new(Clock::now(), still);
    let true_color = true_color(std::env::var("COLORTERM").ok().as_deref());
    let mut last = Instant::now();
    while !app.done {
        while let Ok(news) = heard.try_recv() {
            app.hear(news);
        }
        let passed = last.elapsed().as_secs_f64();
        last = Instant::now();
        work(&server, &tell, app.tick(Clock::now(), passed));

        let mut hits = Hits::new();
        terminal.draw(|frame| hits = draw(&app, frame, true_color))?;

        let until = Instant::now() + FRAME;
        while !app.done && event::poll(until.saturating_duration_since(Instant::now()))? {
            let asked = match event::read()? {
                // Windows also tells when a key is let go.
                Event::Key(key) if key.kind != KeyEventKind::Release => {
                    app.press(key.code, key.modifiers)
                }
                Event::Mouse(mouse) if mouse.kind == MouseEventKind::Down(MouseButton::Left) => {
                    app.click(Position::new(mouse.column, mouse.row), &hits)
                }
                Event::Resize(..) => None,
                _ => continue,
            };
            work(&server, &tell, asked);
            // Show what it did at once.
            break;
        }
    }
    Ok(())
}

/// Draws the page in the middle of the window, at the size that fits.
fn draw(app: &App, frame: &mut Frame, true_color: bool) -> Hits {
    let area = frame.area();
    let black = if true_color {
        Color::Rgb(0, 0, 0)
    } else {
        Color::Indexed(16)
    };
    frame.buffer_mut().set_style(area, Style::new().bg(black));
    let fits = |(columns, rows): (u16, u16)| area.width >= columns && area.height >= rows;
    let Some((columns, rows)) = [FULL, SMALL].into_iter().find(|size| fits(*size)) else {
        let mut canvas = Canvas::new(area.width, area.height, true_color);
        let text = format!(
            "Make this window bigger: {} by {} letters. q closes.",
            SMALL.0, SMALL.1
        );
        canvas.put(0, area.height / 2, &text, canvas::Ink::Ink);
        canvas.copy_to(frame.buffer_mut(), 0, 0);
        return Hits::new();
    };
    let (x, y) = ((area.width - columns) / 2, (area.height - rows) / 2);
    let mut canvas = Canvas::new(columns, rows, true_color);
    let hits = screens::draw(app, &mut canvas);
    canvas.copy_to(frame.buffer_mut(), x, y);
    hits.into_iter()
        .map(|(part, hit)| {
            let moved = Rect::new(part.x + x, part.y + y, part.width, part.height);
            (moved, hit)
        })
        .collect()
}

/// Whether the terminal shows exact colors. Windows terminals do, and do not
/// say so.
fn true_color(colorterm: Option<&str>) -> bool {
    cfg!(windows) || matches!(colorterm, Some("truecolor" | "24bit"))
}

/// The health page as plain lines, for a script or a screen reader.
fn print(server: &Server) -> io::Result<ExitCode> {
    let clock = Clock::now();
    match server.look() {
        Look::Seen(seen) => {
            let slow = server.slow(&clock);
            let (lines, code) = report(&rows(&seen, Some(&slow), &clock));
            for line in lines {
                println!("{line}");
            }
            Ok(ExitCode::from(code))
        }
        Look::Off(why) => {
            let code = not_running();
            if let Some(why) = why {
                println!("{why}");
            }
            Ok(code)
        }
        Look::Waking => {
            println!("Anima is starting");
            Ok(ExitCode::from(NOT_RUNNING))
        }
        Look::Locked => Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Anima is running, but did not accept this computer's key",
        )),
        Look::Silent => Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "Anima is running, but did not answer",
        )),
    }
}

fn report(rows: &[data::Row]) -> (Vec<String>, u8) {
    let mut lines = Vec::new();
    let mut code = 0;
    for row in rows {
        let sign = match row.mark {
            Mark::Care => '!',
            Mark::Off => '-',
            Mark::Fine | Mark::Working => '+',
        };
        lines.push(format!("{sign} {:<12} {}", row.name, row.detail));
        if let Some(problem) = row.problem() {
            code = NEEDS_YOU;
            let said = problem.said.iter().filter(|line| !line.is_empty());
            lines.extend(said.map(|line| format!("               {line}")));
        }
    }
    (lines, code)
}

#[cfg(test)]
mod tests {
    use ratatui::backend::TestBackend;
    use ratatui::Terminal;

    use super::app::tests::{open, troubled};
    use super::data::tests::{clock, failing, slow, well};
    use super::*;

    fn drawn(app: &App, columns: u16, rows: u16) -> (String, Hits) {
        let mut terminal = Terminal::new(TestBackend::new(columns, rows)).unwrap();
        let mut hits = Hits::new();
        terminal
            .draw(|frame| hits = draw(app, frame, true))
            .unwrap();
        (terminal.backend().to_string(), hits)
    }

    #[test]
    fn the_page_is_in_the_middle_and_so_are_its_clicks() {
        let app = open(well());
        let (_, near) = drawn(&app, 100, 30);
        let (text, far) = drawn(&app, 120, 40);
        assert!(text.contains("I’m well."));
        assert_eq!(near.len(), far.len());
        assert_eq!(
            (far[0].0.x, far[0].0.y),
            (near[0].0.x + 10, near[0].0.y + 5)
        );
    }

    #[test]
    fn every_window_size_draws_something() {
        let app = troubled();
        for (columns, rows) in [
            (1, 1),
            (30, 5),
            (79, 24),
            (80, 23),
            (80, 24),
            (99, 30),
            (300, 90),
        ] {
            drawn(&app, columns, rows);
        }
        assert!(drawn(&app, 79, 24).0.contains("Make this window bigger"));
        assert!(drawn(&app, 80, 24).0.contains("One thing needs you."));
    }

    #[test]
    fn plain_lines_end_with_whether_something_needs_the_owner() {
        let mut seen = well();
        let (lines, code) = report(&rows(&seen, Some(&slow()), &clock()));
        assert_eq!(
            (lines[0].as_str(), code),
            ("+ Anima        Running for 3 days", 0)
        );
        seen.automations = vec![failing()];
        let (lines, code) = report(&rows(&seen, Some(&slow()), &clock()));
        assert_eq!(code, 1);
        assert!(
            lines.contains(&"! Automations  1 keeps failing".to_string()),
            "{lines:?}"
        );
    }

    #[test]
    fn exact_colors_are_used_where_the_terminal_says_so() {
        assert!(true_color(Some("truecolor")));
        assert_eq!(true_color(None), cfg!(windows));
    }
}
