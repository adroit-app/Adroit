//! Reading and writing the keys a file of bindings names.

use super::{Chord, Error};

pub(super) fn parse_sequence(text: &str) -> Result<Vec<Chord>, Error> {
    let chords: Vec<Chord> = text
        .split(' ')
        .filter(|t| !t.is_empty())
        .map(Chord::parse)
        .collect::<Result<_, _>>()?;
    if chords.is_empty() {
        return Err(Error(format!("{text:?} is not a key")));
    }
    Ok(chords)
}

pub(super) fn show_sequence(chords: &[Chord]) -> String {
    chords
        .iter()
        .map(Chord::to_string)
        .collect::<Vec<_>>()
        .join(" ")
}
