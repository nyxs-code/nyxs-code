//! The picture that goes with a message when the user has drawn over the video: the frame as the player
//! shows it, small enough for a model, with the marks on it. The player's page only gives the frame; the
//! shrinking, the strokes and the JPEG are made here, off the interface's thread.
//!
//! The marks come in the composition's pixels (`src/lib/video/marks.ts`), and `view` says which part of it
//! the captured area shows, so they fall in place at any zoom of the player.

use std::time::Instant;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Webview};

use crate::preview_webview::{capture_rgba, shrink_rgba};

type Point = (f32, f32);
type Color = [u8; 3];

const JPEG_QUALITY: u8 = 85;
const MOST_MARKS: usize = 40;
const MOST_POINTS: usize = 2000;

// How the marks look, as shares of the picture's shorter side. The canvas over the player draws with the
// same numbers (`MARK_LOOK` in marks.ts), so what the user sees is what the agent gets.
const STROKE: f32 = 0.0112;
const LEAST_STROKE: f32 = 3.0;
const BADGE: f32 = 0.031;
const LEAST_BADGE: f32 = 11.0;

// The arrow of `src/lib/arrowShape.ts` (`ARROW`), in widths of its body: its head's length and how far it
// goes to each side, and the share of a short arrow the head may take.
const HEAD_LENGTH: f32 = 4.5;
const HEAD_HALF: f32 = 2.2;
const HEAD_MOST: f32 = 0.6;

#[derive(Deserialize, Clone, Copy, Debug)]
pub struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Arrow,
    Circle,
    Rect,
    Pen,
    Number,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Mark {
    tool: Tool,
    /// As `VideoMark.points`.
    points: Vec<Point>,
    /// `#rrggbb`.
    color: String,
    /// Written beside it when there are several, to be able to say "the 2".
    #[serde(default)]
    label: Option<u32>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MarksPicture {
    /// JPEG, base64.
    data: String,
    width: u32,
    height: u32,
    capture_ms: u32,
    draw_ms: u32,
}

/// The window area `area` (CSS pixels), which shows the part `view` of the composition, with `marks` on it
/// and at most `max` pixels on its longer side.
#[tauri::command]
pub async fn video_marks_picture(
    app: AppHandle,
    webview: Webview,
    area: Area,
    view: Area,
    marks: Vec<Mark>,
    max: u32,
) -> Result<MarksPicture, String> {
    let began = Instant::now();
    let (rgba, w, h) = capture_rgba(
        &app,
        &webview,
        (area.x, area.y, area.width, area.height),
        None,
    )
    .await?;
    let capture_ms = began.elapsed().as_millis() as u32;
    tauri::async_runtime::spawn_blocking(move || {
        let began = Instant::now();
        let (jpeg, width, height) = compose(rgba, w, h, view, &marks, max)?;
        Ok(MarksPicture {
            data: base64::engine::general_purpose::STANDARD.encode(jpeg),
            width,
            height,
            capture_ms,
            draw_ms: began.elapsed().as_millis() as u32,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn compose(
    rgba: Vec<u8>,
    w: u32,
    h: u32,
    view: Area,
    marks: &[Mark],
    max: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    if w == 0 || h == 0 || rgba.len() < w as usize * h as usize * 4 {
        return Err("There is no picture to draw on.".into());
    }
    if !(view.width > 0.0 && view.height > 0.0 && view.x.is_finite() && view.y.is_finite()) {
        return Err("The part of the video on screen has no size.".into());
    }
    if marks.len() > MOST_MARKS || marks.iter().any(|m| m.points.len() > MOST_POINTS) {
        return Err("Too many marks for one picture.".into());
    }
    let scale = (max.max(16) as f64 / w.max(h) as f64).min(1.0);
    let ow = ((w as f64 * scale).round() as u32).max(1);
    let oh = ((h as f64 * scale).round() as u32).max(1);
    if ow > u16::MAX as u32 || oh > u16::MAX as u32 {
        return Err("The picture is too large for a JPEG.".into());
    }
    let pixels = if (ow, oh) == (w, h) {
        rgba
    } else {
        shrink_rgba(&rgba, w, h, ow, oh)
    };
    let mut paper = Paper {
        pixels,
        width: ow as usize,
        height: oh as usize,
    };
    let place = |&(x, y): &Point| {
        (
            ((x as f64 - view.x) * ow as f64 / view.width) as f32,
            ((y as f64 - view.y) * oh as f64 / view.height) as f32,
        )
    };
    let least = ow.min(oh) as f32;
    let drawn = marks
        .iter()
        .map(|m| {
            let points: Vec<Point> = m.points.iter().map(place).collect();
            if points.is_empty() || points.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
                return Err("A mark has no place in the video.".to_string());
            }
            Ok((m, points, parse_color(&m.color)?))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let thick = (least * STROKE).max(LEAST_STROKE);
    for (mark, points, color) in &drawn {
        if mark.tool == Tool::Arrow {
            if let Some(arrow) = arrow_of(points[0], points[points.len() - 1], thick) {
                paper.stroke(&[arrow.line.to_vec()], arrow.width / 2.0, *color);
                paper.fill(arrow.head, *color);
                continue;
            }
        }
        paper.stroke(&paths_of(mark.tool, points), thick / 2.0, *color);
    }
    // Over every stroke: a number under another mark couldn't be read.
    for (mark, points, color) in &drawn {
        if let Some(label) = mark.label {
            paper.badge(
                badge_at(mark.tool, points),
                label,
                *color,
                (least * BADGE).max(LEAST_BADGE),
            );
        }
    }
    let mut jpeg = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut jpeg, JPEG_QUALITY);
    // Every pixel keeps its own color: with one for each four, a thin red line comes out brown.
    encoder.set_sampling_factor(jpeg_encoder::SamplingFactor::F_1_1);
    encoder
        .encode(
            &paper.pixels,
            ow as u16,
            oh as u16,
            jpeg_encoder::ColorType::Rgba,
        )
        .map_err(|e| format!("Couldn't encode the picture: {e}"))?;
    Ok((jpeg, ow, oh))
}

fn parse_color(text: &str) -> Result<Color, String> {
    let bad = || format!("{text:?} isn't a #rrggbb color.");
    let hex = text
        .strip_prefix('#')
        .filter(|h| h.len() == 6 && h.is_ascii())
        .ok_or_else(bad)?;
    let part = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|_| bad());
    Ok([part(0)?, part(2)?, part(4)?])
}

/// Black or white, whichever is read over a color.
fn against([r, g, b]: Color) -> Color {
    let light = 0.299 * r as f32 + 0.587 * g as f32 + 0.114 * b as f32;
    if light > 165.0 {
        [20, 20, 20]
    } else {
        [255, 255, 255]
    }
}

fn corners(points: &[Point]) -> (f32, f32, f32, f32) {
    points.iter().fold(
        (
            f32::INFINITY,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NEG_INFINITY,
        ),
        |(x0, y0, x1, y1), &(x, y)| (x0.min(x), y0.min(y), x1.max(x), y1.max(y)),
    )
}

struct Arrow {
    width: f32,
    /// The body, up to the head's base.
    line: [Point; 2],
    /// The tip and the two ends of the base.
    head: [Point; 3],
}

/// `arrowShape` of `src/lib/arrowShape.ts`. None for a press that hardly moved, which is a dot, as on
/// the canvas over the player.
fn arrow_of(from: Point, tip: Point, thick: f32) -> Option<Arrow> {
    let (dx, dy) = (tip.0 - from.0, tip.1 - from.1);
    let length = dx.hypot(dy);
    if length < thick {
        return None;
    }
    let width = thick.min(length * HEAD_MOST / HEAD_LENGTH);
    let (ux, uy) = (dx / length, dy / length);
    let (long, half) = (width * HEAD_LENGTH, width * HEAD_HALF);
    let base = (tip.0 - ux * long, tip.1 - uy * long);
    Some(Arrow {
        width,
        line: [from, base],
        head: [
            tip,
            (base.0 - uy * half, base.1 + ux * half),
            (base.0 + uy * half, base.1 - ux * half),
        ],
    })
}

/// The lines a mark is drawn with, in the picture's pixels.
fn paths_of(tool: Tool, points: &[Point]) -> Vec<Vec<Point>> {
    let last = points[points.len() - 1];
    let (x0, y0, x1, y1) = corners(points);
    match tool {
        // Its badge is all of it.
        Tool::Number => Vec::new(),
        Tool::Pen => vec![points.to_vec()],
        Tool::Rect => vec![vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]],
        Tool::Circle => {
            const STEPS: usize = 96;
            let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
            let (rx, ry) = ((x1 - x0) / 2.0, (y1 - y0) / 2.0);
            vec![(0..=STEPS)
                .map(|i| {
                    let a = std::f32::consts::TAU * i as f32 / STEPS as f32;
                    (cx + rx * a.cos(), cy + ry * a.sin())
                })
                .collect()]
        }
        // Only the one `arrow_of` leaves as a dot.
        Tool::Arrow => vec![vec![last]],
    }
}

/// Where a mark's number goes: where it begins, or its area's corner.
fn badge_at(tool: Tool, points: &[Point]) -> Point {
    match tool {
        Tool::Circle | Tool::Rect => {
            let (x0, y0, x1, y1) = corners(points);
            // A circle doesn't reach its box's corner.
            let k = if tool == Tool::Circle { 0.146 } else { 0.0 };
            (x0 + (x1 - x0) * k, y0 + (y1 - y0) * k)
        }
        _ => points[0],
    }
}

/// How much of each pixel some lines cover, over the box they take.
struct Cover {
    x: usize,
    y: usize,
    width: usize,
    alpha: Vec<u8>,
}

struct Paper {
    /// RGBA.
    pixels: Vec<u8>,
    width: usize,
    height: usize,
}

impl Paper {
    /// Lines with round ends, `radius` to each side. Together, so where two cross isn't darker.
    fn stroke(&mut self, paths: &[Vec<Point>], radius: f32, color: Color) {
        if let Some(cover) = self.cover(paths, radius) {
            self.paint(&cover, color);
        }
    }

    /// A filled triangle.
    fn fill(&mut self, points: [Point; 3], color: Color) {
        let (x0, y0, x1, y1) = corners(&points);
        let left = (x0 - 1.0).floor().max(0.0) as usize;
        let top = (y0 - 1.0).floor().max(0.0) as usize;
        let right = ((x1 + 1.0).ceil().max(0.0) as usize).min(self.width);
        let bottom = ((y1 + 1.0).ceil().max(0.0) as usize).min(self.height);
        if right <= left || bottom <= top {
            return;
        }
        let [a, b, c] = points;
        let turn = ((b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0)).signum();
        // How far outside each side a point is.
        let sides = [(a, b), (b, c), (c, a)].map(|(p, q)| {
            let (dx, dy) = (q.0 - p.0, q.1 - p.1);
            let k = turn / dx.hypot(dy).max(1e-6);
            move |x: f32, y: f32| ((x - p.0) * dy - (y - p.1) * dx) * k
        });
        let alpha = (top..bottom)
            .flat_map(|y| (left..right).map(move |x| (x as f32 + 0.5, y as f32 + 0.5)))
            .map(|(x, y)| {
                let out = sides.iter().fold(f32::MIN, |far, side| far.max(side(x, y)));
                ((0.5 - out).clamp(0.0, 1.0) * 255.0) as u8
            })
            .collect();
        let cover = Cover {
            x: left,
            y: top,
            width: right - left,
            alpha,
        };
        self.paint(&cover, color);
    }

    fn cover(&self, paths: &[Vec<Point>], radius: f32) -> Option<Cover> {
        let reach = radius + 1.0;
        let (x0, y0, x1, y1) = paths
            .iter()
            .filter(|p| !p.is_empty())
            .map(|p| corners(p))
            .reduce(|a, b| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3)))?;
        let left = (x0 - reach).floor().max(0.0) as usize;
        let top = (y0 - reach).floor().max(0.0) as usize;
        let right = ((x1 + reach).ceil().max(0.0) as usize).min(self.width);
        let bottom = ((y1 + reach).ceil().max(0.0) as usize).min(self.height);
        if right <= left || bottom <= top {
            return None;
        }
        let width = right - left;
        let mut alpha = vec![0u8; width * (bottom - top)];
        for path in paths {
            let single = path.len() == 1;
            for i in 0..if single {
                1
            } else {
                path.len().saturating_sub(1)
            } {
                let a = path[i];
                let b = if single { a } else { path[i + 1] };
                let (dx, dy) = (b.0 - a.0, b.1 - a.1);
                let len2 = dx * dx + dy * dy;
                let from = ((a.1.min(b.1) - reach).floor().max(top as f32)) as usize;
                let to = ((a.1.max(b.1) + reach).ceil().max(0.0) as usize).min(bottom);
                for y in from..to {
                    let py = y as f32 + 0.5;
                    // The stretch of the line this row can touch: a long diagonal isn't its whole box.
                    let (t0, t1) = if dy.abs() < 1e-3 {
                        (0.0, 1.0)
                    } else {
                        let (p, q) = ((py - reach - a.1) / dy, (py + reach - a.1) / dy);
                        (p.min(q).clamp(0.0, 1.0), p.max(q).clamp(0.0, 1.0))
                    };
                    let (xa, xb) = (a.0 + dx * t0, a.0 + dx * t1);
                    let start = ((xa.min(xb) - reach).floor().max(left as f32)) as usize;
                    let end = ((xa.max(xb) + reach).ceil().max(0.0) as usize).min(right);
                    for x in start..end {
                        let px = x as f32 + 0.5;
                        let t = if len2 > 0.0 {
                            (((px - a.0) * dx + (py - a.1) * dy) / len2).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        let away = (px - a.0 - dx * t).hypot(py - a.1 - dy * t);
                        let c = ((radius + 0.5 - away).clamp(0.0, 1.0) * 255.0) as u8;
                        let at = (y - top) * width + x - left;
                        alpha[at] = alpha[at].max(c);
                    }
                }
            }
        }
        Some(Cover {
            x: left,
            y: top,
            width,
            alpha,
        })
    }

    fn paint(&mut self, cover: &Cover, color: Color) {
        for (row, line) in cover.alpha.chunks_exact(cover.width).enumerate() {
            for (col, &a) in line.iter().enumerate() {
                if a == 0 {
                    continue;
                }
                let k = a as f32 / 255.0;
                let at = ((cover.y + row) * self.width + cover.x + col) * 4;
                for (c, &to) in color.iter().enumerate() {
                    let was = self.pixels[at + c] as f32;
                    self.pixels[at + c] = (was + (to as f32 - was) * k).round() as u8;
                }
                self.pixels[at + 3] = 255;
            }
        }
    }

    /// A number in a disc, whole inside the picture.
    fn badge(&mut self, at: Point, number: u32, color: Color, radius: f32) {
        let inside = |v: f32, size: usize| {
            let half = size as f32 / 2.0;
            v.clamp(radius.min(half), (size as f32 - radius).max(half))
        };
        let at = (inside(at.0, self.width), inside(at.1, self.height));
        self.stroke(&[vec![at]], radius, color);
        let digits: Vec<u8> = number.to_string().bytes().map(|b| b - b'0').collect();
        // Digits are drawn on a grid of 1 x 1.6; two of them go smaller to fit the disc.
        let unit = radius * if digits.len() > 1 { 0.5 } else { 0.68 };
        let step = unit * 1.45;
        let wide = step * (digits.len() - 1) as f32 + unit;
        let (left, top) = (at.0 - wide / 2.0, at.1 - unit * 0.8);
        let lines: Vec<Vec<Point>> = digits
            .iter()
            .enumerate()
            .map(|(i, &d)| {
                digit(d)
                    .iter()
                    .map(|&(x, y)| (left + step * i as f32 + x * unit, top + y * unit))
                    .collect()
            })
            .collect();
        self.stroke(&lines, (radius * 0.12).max(0.9), against(color));
    }
}

/// A digit in one stroke, on a grid 1 wide and 1.6 high: ten shapes don't need a font.
fn digit(d: u8) -> Vec<Point> {
    let six = [
        (0.85, 0.05),
        (0.35, 0.3),
        (0.0, 0.95),
        (0.0, 1.25),
        (0.3, 1.6),
        (0.7, 1.6),
        (1.0, 1.25),
        (1.0, 1.0),
        (0.7, 0.7),
        (0.3, 0.7),
        (0.0, 1.0),
    ];
    match d {
        0 => vec![
            (0.0, 0.35),
            (0.3, 0.0),
            (0.7, 0.0),
            (1.0, 0.35),
            (1.0, 1.25),
            (0.7, 1.6),
            (0.3, 1.6),
            (0.0, 1.25),
            (0.0, 0.35),
        ],
        1 => vec![(0.15, 0.35), (0.6, 0.0), (0.6, 1.6)],
        2 => vec![
            (0.0, 0.4),
            (0.3, 0.0),
            (0.75, 0.0),
            (1.0, 0.35),
            (0.9, 0.75),
            (0.0, 1.6),
            (1.0, 1.6),
        ],
        3 => vec![
            (0.0, 0.2),
            (0.35, 0.0),
            (0.75, 0.0),
            (1.0, 0.35),
            (0.75, 0.72),
            (0.4, 0.75),
            (0.75, 0.8),
            (1.0, 1.2),
            (0.7, 1.6),
            (0.3, 1.6),
            (0.0, 1.4),
        ],
        4 => vec![(0.75, 1.6), (0.75, 0.0), (0.0, 1.1), (1.0, 1.1)],
        5 => vec![
            (0.95, 0.0),
            (0.15, 0.0),
            (0.05, 0.7),
            (0.55, 0.6),
            (1.0, 0.9),
            (1.0, 1.25),
            (0.65, 1.6),
            (0.25, 1.6),
            (0.0, 1.4),
        ],
        6 => six.to_vec(),
        7 => vec![(0.0, 0.0), (1.0, 0.0), (0.35, 1.6)],
        8 => vec![
            (0.5, 0.75),
            (0.1, 0.5),
            (0.1, 0.25),
            (0.35, 0.0),
            (0.65, 0.0),
            (0.9, 0.25),
            (0.9, 0.5),
            (0.5, 0.75),
            (0.0, 1.1),
            (0.0, 1.3),
            (0.3, 1.6),
            (0.7, 1.6),
            (1.0, 1.3),
            (1.0, 1.1),
            (0.5, 0.75),
        ],
        // A 6 upside down.
        _ => six.iter().map(|&(x, y)| (1.0 - x, 1.6 - y)).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: &str = "#e5342b";

    fn view(width: f64, height: f64) -> Area {
        Area {
            x: 0.0,
            y: 0.0,
            width,
            height,
        }
    }

    fn mark(tool: Tool, points: &[Point], label: Option<u32>) -> Mark {
        Mark {
            tool,
            points: points.to_vec(),
            color: RED.into(),
            label,
        }
    }

    fn grey(w: u32, h: u32) -> Vec<u8> {
        [90, 90, 90, 255].repeat((w * h) as usize)
    }

    fn decoded(jpeg: &[u8]) -> (Vec<u8>, usize) {
        use zune_core::bytestream::ZCursor;
        let mut d = zune_jpeg::JpegDecoder::new(ZCursor::new(jpeg));
        let pixels = d.decode().unwrap();
        (pixels, d.info().unwrap().width as usize)
    }

    fn is_red((pixels, width): &(Vec<u8>, usize), x: usize, y: usize) -> bool {
        let at = (y * width + x) * 3;
        pixels[at] as i32 - pixels[at + 1] as i32 > 70 && pixels[at + 2] < 150
    }

    #[test]
    fn marks_fall_where_they_were_drawn_whatever_the_size_of_the_picture() {
        // A 1920x1080 video in a 1200x675 picture, sent at 600.
        let marks = [
            mark(Tool::Rect, &[(480.0, 270.0), (1440.0, 810.0)], None),
            mark(Tool::Arrow, &[(100.0, 100.0), (300.0, 100.0)], None),
        ];
        let (jpeg, w, h) = compose(
            grey(1200, 675),
            1200,
            675,
            view(1920.0, 1080.0),
            &marks,
            600,
        )
        .unwrap();
        assert_eq!((w, h), (600, 338));
        let shot = decoded(&jpeg);
        assert!(is_red(&shot, 300, 84), "the rectangle's top edge");
        assert!(is_red(&shot, 150, 169), "and its left one");
        assert!(is_red(&shot, 60, 31), "the arrow's line");
        assert!(!is_red(&shot, 300, 169), "nothing inside the rectangle");
    }

    #[test]
    fn an_arrow_has_a_filled_head_that_ends_at_its_tip() {
        // The same numbers as in arrowShape.test.ts.
        let long = arrow_of((0.0, 0.0), (100.0, 0.0), 4.0).unwrap();
        assert_eq!(long.width, 4.0);
        assert_eq!(long.line, [(0.0, 0.0), (82.0, 0.0)]);
        assert_eq!(long.head, [(100.0, 0.0), (82.0, 8.8), (82.0, -8.8)]);
        let short = arrow_of((0.0, 0.0), (0.0, 15.0), 4.0).unwrap();
        assert!((short.width - 2.0).abs() < 1e-4);
        assert!((short.line[1].1 - 6.0).abs() < 1e-4, "its body still shows");
        assert!(arrow_of((5.0, 5.0), (5.0, 5.0), 4.0).is_none());

        let arrow = mark(Tool::Arrow, &[(40.0, 100.0), (300.0, 100.0)], None);
        let (jpeg, ..) =
            compose(grey(400, 400), 400, 400, view(400.0, 400.0), &[arrow], 1280).unwrap();
        let shot = decoded(&jpeg);
        assert!(is_red(&shot, 100, 100), "the body");
        assert!(
            is_red(&shot, 283, 106),
            "inside the head, away from its middle"
        );
        assert!(
            !is_red(&shot, 296, 106),
            "which narrows to a point at the tip"
        );
        assert!(!is_red(&shot, 304, 100), "and goes no further");
    }

    #[test]
    fn a_zoomed_player_shows_only_a_part_of_the_video() {
        let part = Area {
            x: 960.0,
            y: 540.0,
            width: 400.0,
            height: 400.0,
        };
        let line = mark(Tool::Pen, &[(960.0, 740.0), (1360.0, 740.0)], None);
        let (jpeg, ..) = compose(grey(400, 400), 400, 400, part, &[line], 1280).unwrap();
        let shot = decoded(&jpeg);
        assert!(is_red(&shot, 200, 200));
        assert!(!is_red(&shot, 200, 100));
    }

    #[test]
    fn numbers_stay_inside_the_picture_and_are_told_apart() {
        let at = |label| {
            let m = mark(Tool::Number, &[(0.0, 0.0)], Some(label));
            compose(grey(320, 180), 320, 180, view(320.0, 180.0), &[m], 1280)
                .unwrap()
                .0
        };
        let one = decoded(&at(1));
        assert!(
            is_red(&one, 5, 13),
            "the disc is whole, moved in from the corner"
        );
        assert_ne!(one.0, decoded(&at(2)).0);
        assert_ne!(one.0, decoded(&at(12)).0);
        for d in 0..10 {
            assert!(digit(d)
                .iter()
                .all(|&(x, y)| (0.0..=1.0).contains(&x) && (0.0..=1.6).contains(&y)));
        }
    }

    #[test]
    fn a_mark_off_the_picture_draws_nothing_and_a_bad_one_is_refused() {
        let plain = compose(grey(64, 64), 64, 64, view(64.0, 64.0), &[], 1280).unwrap();
        let out = mark(Tool::Pen, &[(-500.0, -500.0), (-400.0, -480.0)], None);
        let with = compose(grey(64, 64), 64, 64, view(64.0, 64.0), &[out], 1280).unwrap();
        assert_eq!(plain, with);
        let mut bad = mark(Tool::Pen, &[(1.0, 1.0)], None);
        bad.color = "red".into();
        assert!(compose(grey(64, 64), 64, 64, view(64.0, 64.0), &[bad], 1280).is_err());
        let empty = mark(Tool::Pen, &[], None);
        assert!(compose(grey(64, 64), 64, 64, view(64.0, 64.0), &[empty], 1280).is_err());
        assert!(compose(grey(64, 64), 64, 64, view(0.0, 64.0), &[], 1280).is_err());
    }

    /// `cargo test --release --lib video::marks::tests::how_long -- --ignored --nocapture`
    #[test]
    #[ignore = "a measurement: a 4K window with twenty marks"]
    fn how_long_a_picture_takes() {
        let stroke: Vec<Point> = (0..160)
            .map(|i| (i as f32 * 12.0, 540.0 + 400.0 * (i as f32 / 9.0).sin()))
            .collect();
        let marks: Vec<Mark> = (0..20)
            .map(|i| match i % 3 {
                0 => mark(Tool::Pen, &stroke, Some(i + 1)),
                1 => mark(
                    Tool::Circle,
                    &[(100.0, 100.0), (1800.0, 1000.0)],
                    Some(i + 1),
                ),
                _ => mark(Tool::Arrow, &[(50.0, 1050.0), (1850.0, 40.0)], Some(i + 1)),
            })
            .collect();
        let picture = grey(3840, 2160);
        let began = Instant::now();
        let (jpeg, w, h) =
            compose(picture, 3840, 2160, view(1920.0, 1080.0), &marks, 1280).unwrap();
        println!(
            "marks: {w}x{h}, {} KB in {} ms",
            jpeg.len() / 1024,
            began.elapsed().as_millis()
        );
    }
}
