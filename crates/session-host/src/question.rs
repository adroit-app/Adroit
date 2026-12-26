//! Whether an agent's answer ends by asking the user something. Agents ask in
//! prose far more often than through a request of the protocol, and one that
//! does not say through Adroit's tool that it waits is still to be noticed.

use pulldown_cmark::{Event, Parser, Tag, TagEnd};

/// Whether the end of `answer`, written in Markdown, asks a question: its last
/// paragraph does, or the list it ends with or what introduces that list.
pub(crate) fn asks(answer: &str) -> bool {
    for block in blocks(answer).iter().rev() {
        if questions(&block.prose) {
            return true;
        }
        if !block.list {
            return false;
        }
    }
    false
}

struct Block {
    list: bool,
    prose: String,
}

/// The outermost blocks of `answer` that say something in the agent's own
/// words: neither code nor a quote.
fn blocks(answer: &str) -> Vec<Block> {
    let mut blocks = Vec::<Block>::new();
    let mut depth = 0;
    // How many code blocks and quotes the parser is inside of.
    let mut foreign = 0;
    for event in Parser::new(answer) {
        match event {
            Event::Start(tag) => {
                let borrowed = matches!(tag, Tag::CodeBlock(_) | Tag::BlockQuote(_));
                if depth == 0 && !borrowed {
                    blocks.push(Block {
                        list: matches!(tag, Tag::List(_)),
                        prose: String::new(),
                    });
                }
                depth += 1;
                foreign += usize::from(borrowed);
            }
            Event::End(tag) => {
                depth -= 1;
                foreign -= usize::from(matches!(tag, TagEnd::CodeBlock | TagEnd::BlockQuote(_)));
                // Keeps the items of a list from running into each other.
                if let Some(block) = blocks.last_mut() {
                    block.prose.push('\n');
                }
            }
            Event::Text(text) if foreign == 0 => {
                if let Some(block) = blocks.last_mut() {
                    block.prose.push_str(&text);
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                if let Some(block) = blocks.last_mut() {
                    block.prose.push('\n');
                }
            }
            _ => {}
        }
    }
    blocks.retain(|block| !block.prose.trim().is_empty());
    blocks
}

fn questions(prose: &str) -> bool {
    let mut characters = prose.chars().peekable();
    while let Some(character) = characters.next() {
        match character {
            '？' => return true,
            // Followed by more of a word, it is part of an address.
            '?' if characters
                .peek()
                .is_none_or(|next| !next.is_ascii_alphanumeric() && !"=&%/_".contains(*next)) =>
            {
                return true;
            }
            _ => {}
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_whose_end_puts_a_question_asks() {
        for answer in [
            "Shall I push it?",
            "変更しました。\n\nPR をマージしてよいですか？",
            "Merge it? I would release it afterwards.",
            "マージしてよいですか？（リリースはしません）",
            "Done.\n\n**Shall I merge it?**\n",
            "Shall I apply this?\n\n```diff\n+ one\n```",
            "Which one?\n\n1. The first\n2. The second",
            "どちらにしますか？\n- A\n- B",
            "To settle:\n\n- Shall I merge it?\n- Release it too?",
            "Shall I merge it?\n\n---\n\n<!-- end -->",
            "Which one?\n\n- The first\n\n  It keeps the setup.\n\n- The second\n\n- Neither",
        ] {
            assert!(asks(answer), "{answer}");
        }
    }

    #[test]
    fn an_answer_that_ends_otherwise_does_not() {
        for answer in [
            "",
            "Done.",
            "Why did it fail? The lock was held.\n\nI fixed it and the tests pass.",
            "It is at https://example.com/list?page=2",
            "I made the pattern `a?`",
            "I made the pattern ``a?`` too.",
            "Done:\n\n```\nproceed?\n```",
            "The page says:\n\n> Are you sure?\n\nI pressed yes.",
            "What changed?\n\nThree things:\n\n- the host\n- the page",
        ] {
            assert!(!asks(answer), "{answer}");
        }
    }
}
