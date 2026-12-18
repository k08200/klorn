//! The taskbar badge (W-3): the one `needsYouCount` (founder decision F1, §2.1
//! "Dock/taskbar badge = needsYouCount") as the taskbar button's overlay icon.
//! Windows has no numeric badge API for an unpackaged desktop app (Tauri's
//! `set_badge_count` is unsupported there), so the shell draws the overlay
//! itself: a 32×32 red disc (#C42B1C, the Windows "attention" red) with the
//! count in white — 1 to 9, then "9+" — and shows none at zero. White on
//! #C42B1C is 5.9:1. The same number is in the tray tooltip as text.

/// Side of the overlay image, px (Windows scales it to 16 at 100 %).
pub const SIZE: u32 = 32;
const RED: [u8; 3] = [0xC4, 0x2B, 0x1C];

/// 3×5 bitmap glyphs: digits 0–9 and "+", row-major, '#' = ink.
const GLYPHS: [[&str; 5]; 11] = [
    ["###", "#.#", "#.#", "#.#", "###"],
    [".#.", "##.", ".#.", ".#.", "###"],
    ["###", "..#", "###", "#..", "###"],
    ["###", "..#", "###", "..#", "###"],
    ["#.#", "#.#", "###", "..#", "..#"],
    ["###", "#..", "###", "..#", "###"],
    ["###", "#..", "###", "#.#", "###"],
    ["###", "..#", "..#", "..#", "..#"],
    ["###", "#.#", "###", "#.#", "###"],
    ["###", "#.#", "###", "..#", "###"],
    ["...", ".#.", "###", ".#.", "..."],
];
const PLUS: usize = 10;

/// The text the badge shows for a count: None at zero. Pure.
pub fn label(count: u32) -> Option<String> {
    match count {
        0 => None,
        1..=9 => Some(count.to_string()),
        _ => Some("9+".into()),
    }
}

fn glyph_index(c: char) -> Option<usize> {
    match c {
        '0'..='9' => Some(c as usize - '0' as usize),
        '+' => Some(PLUS),
        _ => None,
    }
}

/// RGBA pixels (SIZE × SIZE) of the badge for `count`, or None at zero. Pure.
pub fn rgba(count: u32) -> Option<Vec<u8>> {
    let text = label(count)?;
    let size = SIZE as usize;
    let mut px = vec![0u8; size * size * 4];
    // The disc, with a one-pixel soft edge.
    let c = (SIZE as f32 - 1.0) / 2.0;
    let r = SIZE as f32 / 2.0;
    for y in 0..size {
        for x in 0..size {
            let d = ((x as f32 - c).powi(2) + (y as f32 - c).powi(2)).sqrt();
            let alpha = (r - d).clamp(0.0, 1.0);
            if alpha > 0.0 {
                let i = (y * size + x) * 4;
                px[i..i + 3].copy_from_slice(&RED);
                px[i + 3] = (alpha * 255.0).round() as u8;
            }
        }
    }
    // The text, centred: 4× glyphs for one character, 3× for two.
    let glyphs: Vec<usize> = text.chars().filter_map(glyph_index).collect();
    let scale = if glyphs.len() == 1 { 4 } else { 3 };
    let gap = scale;
    let width = glyphs.len() * 3 * scale + (glyphs.len() - 1) * gap;
    let height = 5 * scale;
    let left = (size - width) / 2;
    let top = (size - height) / 2;
    for (n, g) in glyphs.iter().enumerate() {
        let gx = left + n * (3 * scale + gap);
        for (row, line) in GLYPHS[*g].iter().enumerate() {
            for (col, cell) in line.bytes().enumerate() {
                if cell != b'#' {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        let x = gx + col * scale + dx;
                        let y = top + row * scale + dy;
                        let i = (y * size + x) * 4;
                        px[i..i + 4].copy_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
                    }
                }
            }
        }
    }
    Some(px)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_shows_no_badge() {
        assert_eq!(label(0), None);
        assert!(rgba(0).is_none());
    }

    #[test]
    fn counts_read_one_to_nine_then_nine_plus() {
        assert_eq!(label(1).as_deref(), Some("1"));
        assert_eq!(label(9).as_deref(), Some("9"));
        assert_eq!(label(10).as_deref(), Some("9+"));
        assert_eq!(label(4_000).as_deref(), Some("9+"));
    }

    #[test]
    fn the_badge_is_a_red_disc_with_white_text() {
        let px = rgba(3).unwrap();
        assert_eq!(px.len(), (SIZE * SIZE * 4) as usize);
        let at = |x: usize, y: usize| {
            let i = (y * SIZE as usize + x) * 4;
            [px[i], px[i + 1], px[i + 2], px[i + 3]]
        };
        // Corners are transparent, the rim is opaque red.
        assert_eq!(at(0, 0)[3], 0);
        assert_eq!(at(31, 31)[3], 0);
        assert_eq!(at(16, 2), [0xC4, 0x2B, 0x1C, 0xFF]);
        // Some white ink, and every pixel is red, white or clear.
        let mut white = 0;
        for chunk in px.chunks(4) {
            if chunk == [0xFF, 0xFF, 0xFF, 0xFF] {
                white += 1;
            } else {
                assert!(chunk[3] == 0 || chunk[..3] == RED);
            }
        }
        assert!(white > 0);
    }

    #[test]
    fn two_characters_fit_inside_the_disc() {
        // Would panic on an out-of-range index if the layout overflowed.
        assert!(rgba(99).is_some());
    }

    #[test]
    fn different_counts_draw_different_badges() {
        assert_ne!(rgba(1), rgba(7));
        assert_eq!(rgba(12), rgba(99));
    }
}
