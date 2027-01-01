//! The screen as a grid of letters, frames and dots, drawn into a ratatui
//! buffer. `design/phosphor` decides how it looks.

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::Span;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ink {
    Ink,
    Sub,
    Muted,
    Line,
    Pink,
    Rose,
    Petal,
    Ok,
    Warn,
    Bad,
}

/// An ink, and whether its letters are bold.
#[derive(Clone, Copy)]
pub struct Look {
    ink: Ink,
    bold: bool,
}

impl Ink {
    pub fn bold(self) -> Look {
        self.bold_if(true)
    }

    pub fn bold_if(self, bold: bool) -> Look {
        Look { ink: self, bold }
    }

    fn color(self, true_color: bool) -> Color {
        let (hex, nearest) = match self {
            Ink::Ink => (0xf4f3ef, 255),
            Ink::Sub => (0xceccd3, 252),
            Ink::Muted => (0xa8a7b1, 248),
            Ink::Line => (0x39393f, 237),
            Ink::Pink => (0xe94dab, 205),
            Ink::Rose => (0xfb86be, 211),
            Ink::Petal => (0xffbece, 217),
            Ink::Ok => (0x87d7a3, 115),
            Ink::Warn => (0xedbf76, 180),
            Ink::Bad => (0xfa9a9a, 210),
        };
        if true_color {
            Color::from_u32(hex)
        } else {
            Color::Indexed(nearest)
        }
    }
}

impl From<Ink> for Look {
    fn from(ink: Ink) -> Self {
        ink.bold_if(false)
    }
}

pub struct Canvas {
    buffer: Buffer,
    /// Empty cells that dots may not fill.
    kept: Vec<bool>,
    true_color: bool,
}

/// How many cells `text` takes.
pub fn width(text: &str) -> u16 {
    u16::try_from(Span::raw(text).width()).unwrap_or(u16::MAX)
}

/// `text` in at most `max` cells, with an ellipsis where it was cut.
fn cut(text: &str, max: u16) -> String {
    if width(text) <= max {
        return text.to_string();
    }
    let mut kept = String::new();
    for letter in text.chars() {
        kept.push(letter);
        if width(&kept) >= max {
            kept.pop();
            break;
        }
    }
    if max > 0 {
        kept.truncate(kept.trim_end().len());
        kept.push('…');
    }
    kept
}

impl Canvas {
    pub fn new(columns: u16, rows: u16, true_color: bool) -> Self {
        let area = Rect::new(0, 0, columns, rows);
        Self {
            buffer: Buffer::empty(area),
            kept: vec![false; usize::from(columns) * usize::from(rows)],
            true_color,
        }
    }

    pub fn columns(&self) -> u16 {
        self.buffer.area.width
    }

    pub fn rows(&self) -> u16 {
        self.buffer.area.height
    }

    /// Writes `text` and returns the column after it. Text that does not fit
    /// is cut, never wrapped.
    pub fn put(&mut self, x: u16, y: u16, text: &str, look: impl Into<Look>) -> u16 {
        self.put_max(x, y, text, look, u16::MAX)
    }

    pub fn put_max(&mut self, x: u16, y: u16, text: &str, look: impl Into<Look>, max: u16) -> u16 {
        if y >= self.rows() || x >= self.columns() {
            return x;
        }
        let Look { ink, bold } = look.into();
        let mut style = Style::new().fg(ink.color(self.true_color));
        if bold {
            style = style.add_modifier(Modifier::BOLD);
        }
        let max = max.min(self.columns() - x);
        // Names and log lines come from outside: no control characters.
        let clean: String = text.chars().filter(|c| !c.is_control()).collect();
        self.buffer
            .set_stringn(x, y, cut(&clean, max), usize::from(max), style)
            .0
    }

    /// Writes `text` so that it ends before column `x`.
    pub fn right(&mut self, x: u16, y: u16, text: &str, look: impl Into<Look>) {
        self.put(x.saturating_sub(width(text)), y, text, look);
    }

    /// Clears an area and keeps dots out of it, for a card in front of them.
    pub fn blank(&mut self, area: Rect) {
        for y in area.top()..area.bottom().min(self.rows()) {
            for x in area.left()..area.right().min(self.columns()) {
                self.buffer[(x, y)].reset();
                let at = self.at(x, y);
                self.kept[at] = true;
            }
        }
    }

    pub fn frame(&mut self, area: Rect, ink: Ink, handles: bool) {
        let corners = if handles {
            ["□", "□", "□", "□"]
        } else {
            ["┌", "┐", "└", "┘"]
        };
        let (left, right) = (area.left(), area.right() - 1);
        let (top, bottom) = (area.top(), area.bottom() - 1);
        for x in left + 1..right {
            self.put(x, top, "─", ink);
            self.put(x, bottom, "─", ink);
        }
        for y in top + 1..bottom {
            self.put(left, y, "│", ink);
            self.put(right, y, "│", ink);
        }
        for ((x, y), corner) in [(left, top), (right, top), (left, bottom), (right, bottom)]
            .into_iter()
            .zip(corners)
        {
            self.put(x, y, corner, ink);
        }
    }

    /// The column after the last letter in an area.
    pub fn end(&self, area: Rect) -> u16 {
        (area.top()..area.bottom())
            .flat_map(|y| (area.left()..area.right()).map(move |x| (x, y)))
            .filter(|&(x, y)| self.taken(x, y))
            .map(|(x, _)| x + 1)
            .max()
            .unwrap_or(area.left())
    }

    fn at(&self, x: u16, y: u16) -> usize {
        usize::from(y) * usize::from(self.columns()) + usize::from(x)
    }

    fn taken(&self, x: u16, y: u16) -> bool {
        x >= self.columns()
            || y >= self.rows()
            || self.kept[self.at(x, y)]
            || self.buffer[(x, y)].symbol() != " "
    }

    /// Fills an area with braille dots, eight in a cell. `light` answers 0 to
    /// 1 for a dot; `shade` picks the ink for the mean light of a cell. Cells
    /// that hold a letter are left alone.
    pub fn dots(
        &mut self,
        area: Rect,
        light: impl Fn(f32, f32) -> f32,
        shade: impl Fn(f32) -> Ink,
    ) {
        const BITS: [[u32; 2]; 4] = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
        for j in 0..area.height {
            for i in 0..area.width {
                let (x, y) = (area.x + i, area.y + j);
                if self.taken(x, y) {
                    continue;
                }
                let (mut code, mut sum) = (0, 0.0);
                for (b, row) in (0u16..).zip(BITS) {
                    for (a, bit) in (0u16..).zip(row) {
                        let (dx, dy) = (i * 2 + a, j * 4 + b);
                        let level = light(f32::from(dx), f32::from(dy));
                        sum += level;
                        if level > threshold(dx, dy) {
                            code |= bit;
                        }
                    }
                }
                if let Some(dots) = char::from_u32(0x2800 + code).filter(|_| code != 0) {
                    self.put(x, y, dots.encode_utf8(&mut [0; 4]), shade(sum / 8.0));
                }
            }
        }
    }

    /// `gather` 1 is the whole orb. At 0 it has come apart: not running.
    pub fn orb(&mut self, area: Rect, time: f32, gather: f32) {
        let (w, h) = (f32::from(area.width), f32::from(area.height));
        let (cx, cy) = (w - 0.5, h * 2.0 - 0.5);
        let reach = w.min(h * 2.0) * (1.0 + 0.03 * (time * 0.9).sin());
        let light = |dx: f32, dy: f32| {
            let (u, v) = ((dx - cx) / reach, (dy - cy) / reach);
            let drift = noise(u * 3.0 + time * 0.12, v * 3.0 - time * 0.1) - 0.5;
            let r = (u + drift * 0.24).hypot(v + drift * 0.18);
            let body = (1.0 - r / 0.98).max(0.0);
            let texture = noise(u * 7.0 - time * 0.2, v * 7.0 + time * 0.16);
            let whole = body.powf(1.25) * (0.75 + 0.75 * texture);
            let loose = if hash(dx, dy) > 0.94 && r < 1.1 {
                1.0
            } else {
                0.0
            };
            (whole * gather).min(0.94) + loose * (1.0 - gather)
        };
        self.dots(area, light, |mean| match mean {
            _ if gather < 0.4 => Ink::Muted,
            mean if mean > 0.6 => Ink::Ink,
            mean if mean > 0.42 => Ink::Petal,
            _ => Ink::Pink,
        });
    }

    /// Dots that flow to the arrow of the chosen row.
    pub fn flow(&mut self, area: Rect, time: f32) {
        let across = f32::from(area.width) * 2.0;
        self.dots(
            area,
            |dx, dy| (dx / across).powf(1.7) * (0.5 + 0.6 * noise(dx * 0.3 - time * 2.4, dy * 0.6)),
            |mean| if mean > 0.5 { Ink::Petal } else { Ink::Pink },
        );
    }

    /// Copies the finished screen to `target`, with its corner at `x`, `y`.
    pub fn copy_to(&self, target: &mut Buffer, x: u16, y: u16) {
        for row in 0..self.rows() {
            for column in 0..self.columns() {
                if let Some(cell) = target.cell_mut((x + column, y + row)) {
                    let background = cell.bg;
                    *cell = self.buffer[(column, row)].clone();
                    cell.bg = background;
                }
            }
        }
    }
}

/// The 8 by 8 pattern that decides which dots show for a given light.
fn threshold(dx: u16, dy: u16) -> f32 {
    let value = (0..3).fold(0, |value, bit| {
        let (x, y) = ((dx >> bit) & 1, (dy >> bit) & 1);
        value | ((((x ^ y) << 1) | y) << ((2 - bit) * 2))
    });
    (f32::from(value) + 0.5) / 64.0
}

fn hash(x: f32, y: f32) -> f32 {
    let s = (f64::from(x) * 127.1 + f64::from(y) * 311.7).sin() * 43_758.545_3;
    (s - s.floor()) as f32
}

fn noise(x: f32, y: f32) -> f32 {
    let (i, j) = (x.floor(), y.floor());
    let (f, g) = (x - i, y - j);
    let (u, v) = (f * f * (3.0 - 2.0 * f), g * g * (3.0 - 2.0 * g));
    let top = hash(i, j) * (1.0 - u) + hash(i + 1.0, j) * u;
    let bottom = hash(i, j + 1.0) * (1.0 - u) + hash(i + 1.0, j + 1.0) * u;
    top * (1.0 - v) + bottom * v
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(canvas: &Canvas, y: u16) -> String {
        (0..canvas.columns())
            .map(|x| canvas.buffer[(x, y)].symbol())
            .collect::<String>()
            .trim_end()
            .to_string()
    }

    #[test]
    fn text_is_cut_with_an_ellipsis_and_never_leaves_its_row() {
        let mut canvas = Canvas::new(10, 2, true);
        canvas.put(4, 0, "a long name", Ink::Ink);
        assert_eq!(line(&canvas, 0), "    a lon…");
        assert_eq!(line(&canvas, 1), "");
        assert_eq!(cut("one two", 5), "one…");
        assert_eq!(cut("one", 0), "");
        // Outside the screen there is nothing to write on.
        canvas.put(20, 9, "gone", Ink::Ink);
    }

    #[test]
    fn wide_letters_take_two_cells_and_control_characters_are_dropped() {
        let mut canvas = Canvas::new(12, 1, true);
        assert_eq!(canvas.put(0, 0, "言葉", Ink::Ink), 4);
        assert_eq!(cut("言葉言葉", 5), "言葉…");
        assert_eq!(canvas.put(6, 0, "\u{1b}[2Ja\n", Ink::Ink), 10);
        assert!(line(&canvas, 0).ends_with("[2Ja"));
    }

    #[test]
    fn dots_leave_letters_and_kept_cells_alone() {
        let mut canvas = Canvas::new(6, 1, true);
        canvas.put(0, 0, "a", Ink::Ink);
        canvas.blank(Rect::new(2, 0, 2, 1));
        canvas.dots(Rect::new(0, 0, 6, 1), |_, _| 1.0, |_| Ink::Pink);
        assert_eq!(line(&canvas, 0), "a⣿  ⣿⣿");
        assert_eq!(canvas.end(Rect::new(0, 0, 1, 1)), 1);
    }
}
