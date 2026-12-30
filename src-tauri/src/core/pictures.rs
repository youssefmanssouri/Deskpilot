//! Pictures in memory. No Windows dependencies, so this is tested on any platform.

/// Pixels as Windows keeps them: blue, green, red and opacity, top row first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PictureFormat {
    Png,
    Jpg,
}

/// Largest size with the same proportions that fits `limit`. Pictures are never made bigger.
pub fn fit_within((width, height): (u32, u32), limit: (u32, u32)) -> (u32, u32) {
    let scale = (f64::from(limit.0) / f64::from(width))
        .min(f64::from(limit.1) / f64::from(height))
        .min(1.0);
    let scaled = |side: u32| ((f64::from(side) * scale).round() as u32).max(1);
    (scaled(width), scaled(height))
}

impl Picture {
    /// Blue, green and red with the see-through parts on white, for formats without opacity.
    pub fn on_white(&self) -> Vec<u8> {
        self.bgra
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| {
                let alpha = u32::from(p[3]);
                [p[0], p[1], p[2]]
                    .map(|c| ((u32::from(c) * alpha + 255 * (255 - alpha)) / 255) as u8)
            })
            .collect()
    }

    /// The header and rows (last one first) that the clipboard and `.bmp` files use.
    pub fn dib(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(40 + self.bgra.len());
        out.extend(40u32.to_le_bytes());
        out.extend(self.width.to_le_bytes());
        out.extend(self.height.to_le_bytes());
        out.extend(1u16.to_le_bytes());
        out.extend(32u16.to_le_bytes());
        out.extend(0u32.to_le_bytes());
        out.extend((self.bgra.len() as u32).to_le_bytes());
        out.extend([0; 16]);
        for row in self.bgra.chunks_exact(self.width as usize * 4).rev() {
            out.extend(row);
        }
        out
    }

    /// A `.bmp` file: large, but made in no time.
    pub fn bmp(&self) -> Vec<u8> {
        let dib = self.dib();
        let mut out = Vec::with_capacity(14 + dib.len());
        out.extend(b"BM");
        out.extend((14 + dib.len() as u32).to_le_bytes());
        out.extend([0; 4]);
        out.extend(54u32.to_le_bytes());
        out.extend(dib);
        out
    }

    /// The part inside a rectangle, cut to the picture. `None` when nothing is left.
    pub fn crop(&self, left: u32, top: u32, width: u32, height: u32) -> Option<Self> {
        let width = width.min(self.width.checked_sub(left)?);
        let height = height.min(self.height.checked_sub(top)?);
        if width == 0 || height == 0 {
            return None;
        }
        let mut bgra = Vec::with_capacity(width as usize * height as usize * 4);
        for y in top..top + height {
            let start = (y as usize * self.width as usize + left as usize) * 4;
            bgra.extend(&self.bgra[start..start + width as usize * 4]);
        }
        Some(Self {
            width,
            height,
            bgra,
        })
    }
}

/// True for the file name of a picture DeskPilot suggests: plain letters, digits, spaces, dots
/// and dashes, so it can never be a path.
pub fn is_plain_picture_name(name: &str) -> bool {
    (5..=80).contains(&name.len())
        && name.ends_with(".png")
        && !name.starts_with(['.', ' '])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" .-".contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Picture {
        Picture {
            width: 2,
            height: 2,
            bgra: vec![
                1, 2, 3, 255, 4, 5, 6, 255, //
                7, 8, 9, 255, 0, 0, 0, 0,
            ],
        }
    }

    #[test]
    fn sizes_keep_their_proportions_and_never_grow() {
        assert_eq!(fit_within((4000, 3000), (1920, u32::MAX)), (1920, 1440));
        assert_eq!(fit_within((3000, 4000), (800, 800)), (600, 800));
        assert_eq!(fit_within((100, 50), (800, 800)), (100, 50));
        assert_eq!(fit_within((10_000, 1), (100, 100)), (100, 1));
    }

    #[test]
    fn see_through_becomes_white() {
        assert_eq!(sample().on_white()[9..], [255, 255, 255]);
        assert_eq!(sample().on_white()[..3], [1, 2, 3]);
    }

    #[test]
    fn a_bmp_starts_with_the_last_row() {
        let bmp = sample().bmp();
        assert_eq!(&bmp[..2], b"BM");
        assert_eq!(bmp.len(), 54 + 16);
        assert_eq!(bmp[54..57], [7, 8, 9]);
    }

    #[test]
    fn crops_stay_inside() {
        let part = sample().crop(1, 0, 50, 50).unwrap();
        assert_eq!((part.width, part.height), (1, 2));
        assert_eq!(part.bgra, [4, 5, 6, 255, 0, 0, 0, 0]);
        assert!(sample().crop(2, 0, 1, 1).is_none());
        assert!(sample().crop(9, 0, 1, 1).is_none());
    }

    #[test]
    fn suggested_names_are_never_paths() {
        assert!(is_plain_picture_name("Screenshot 2027-01-02 14.05.png"));
        for name in ["..\\a.png", "a/b.png", "C:a.png", ".png", "a.exe", " a.png"] {
            assert!(!is_plain_picture_name(name), "{name}");
        }
    }
}
