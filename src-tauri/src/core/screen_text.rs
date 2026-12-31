//! Puts the pieces of text found in a picture back into lines. No Windows dependencies.

/// Widest space between words of one sentence, in heights of the letters. Columns are further
/// apart, and stay apart.
const WIDEST_SPACE: f32 = 1.5;

/// A piece of text and its place in the picture.
#[derive(Debug, Clone, PartialEq)]
pub struct TextPiece {
    pub text: String,
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl TextPiece {
    fn height(&self) -> f32 {
        self.bottom - self.top
    }

    /// True when `next` goes on where this one ends.
    fn is_followed_by(&self, next: &Self) -> bool {
        let shared = self.bottom.min(next.bottom) - self.top.max(next.top);
        let height = self.height().max(next.height());
        let space = next.left - self.right;
        shared > self.height().min(next.height()) / 2.0
            && space > -height / 2.0
            && space < height * WIDEST_SPACE
    }
}

/// Windows reads text with even spaces, as in a table or a code editor, column by column. Pieces
/// next to each other are joined again; the order is otherwise the one Windows found.
pub fn join_lines(pieces: Vec<TextPiece>) -> String {
    let mut lines: Vec<TextPiece> = Vec::new();
    for piece in pieces {
        match lines.iter_mut().find(|line| line.is_followed_by(&piece)) {
            Some(line) => {
                line.text = format!("{} {}", line.text, piece.text);
                line.right = piece.right;
                line.top = line.top.min(piece.top);
                line.bottom = line.bottom.max(piece.bottom);
            }
            None => lines.push(piece),
        }
    }
    let lines: Vec<String> = lines.into_iter().map(|line| line.text).collect();
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(text: &str, left: f32, top: f32) -> TextPiece {
        TextPiece {
            text: text.to_string(),
            left,
            top,
            right: left + 8.0 * text.len() as f32,
            bottom: top + 14.0,
        }
    }

    #[test]
    fn words_read_column_by_column_become_sentences_again() {
        let pieces = vec![
            piece("The", 0.0, 0.0),
            piece("The", 0.0, 20.0),
            piece("room", 32.0, 3.0),
            piece("room", 32.0, 21.0),
            piece("204", 72.0, 0.0),
            piece("205", 72.0, 20.0),
        ];
        assert_eq!(join_lines(pieces), "The room 204\nThe room 205");
    }

    #[test]
    fn columns_far_apart_and_lines_below_stay_apart() {
        let pieces = vec![
            piece("Left one", 0.0, 0.0),
            piece("Left two", 0.0, 20.0),
            piece("Right one", 200.0, 0.0),
        ];
        assert_eq!(join_lines(pieces), "Left one\nLeft two\nRight one");
        assert_eq!(join_lines(Vec::new()), "");
    }
}
