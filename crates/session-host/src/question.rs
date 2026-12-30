//! Whether an agent's answer ends by asking the user something. Agents ask in
//! prose far more often than through a request of the protocol, and one that
//! does not say through Adroit's tool that it waits is still to be noticed.

use pulldown_cmark::{Event, Parser, Tag, TagEnd};

/// Whether the end of `answer`, written in Markdown, asks a question: its last
/// paragraph does, or the list it ends with or what introduces that list.
pub(crate) fn asks(answer: &str) -> bool {
    for block in blocks(answer).iter().rev() {
        if questions(&block.prose) || asks_unmarked(&block.prose) {
            return true;
        }
        if !block.list {
            return false;
        }
    }
    false
}

/// Stands in a block's prose for inline code.
const CODE: char = '`';

/// Ends a sentence in a block's prose where a paragraph or an item of a list
/// does, as a line break cannot: bold text ends in one too.
const BREAK: char = '\u{2029}';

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
                    block.prose.push(match tag {
                        TagEnd::Paragraph | TagEnd::Item | TagEnd::Heading(_) => BREAK,
                        _ => '\n',
                    });
                }
            }
            Event::Text(text) if foreign == 0 => {
                if let Some(block) = blocks.last_mut() {
                    block.prose.push_str(&text);
                }
            }
            // Keeps the words before inline code from reading as a sentence's end.
            Event::Code(_) if foreign == 0 => {
                if let Some(block) = blocks.last_mut() {
                    block.prose.push(CODE);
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
    blocks.retain(|block| {
        !block
            .prose
            .trim_matches(|c: char| c == CODE || c.is_whitespace())
            .is_empty()
    });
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

/// Whether a sentence of `prose` asks or requests in Japanese, which often
/// carries no question mark: its ending alone tells.
fn asks_unmarked(prose: &str) -> bool {
    // A line break is no end: a sentence can go on past it.
    unquoted(prose)
        .split(['。', '！', '!', BREAK])
        .any(|sentence| {
            // An aside in parentheses is the agent's own.
            let sentence =
                sentence.trim_end_matches(|c: char| c.is_whitespace() || "）)".contains(c));
            sentence.ends_with("ください")
                || sentence.ends_with("下さい")
                || sentence.strip_suffix('か').is_some_and(asks_with_ka)
        })
}

/// `prose` without what it quotes in 「」 or 『』, which is someone else's
/// words; a quote left open runs to the end, and one nested in another
/// does not close it.
fn unquoted(prose: &str) -> String {
    let mut kept = String::with_capacity(prose.len());
    let mut depth = 0usize;
    for character in prose.chars() {
        match character {
            '「' | '『' => depth += 1,
            '」' | '』' => depth = depth.saturating_sub(1),
            _ if depth == 0 => kept.push(character),
            _ => {}
        }
    }
    kept
}

/// Whether `か` after `before` asks: words end in it too, as わずか and
/// 確か do.
fn asks_with_ka(before: &str) -> bool {
    [
        "ます",
        "です",
        "でしょう",
        "ません",
        "でした",
        "ました",
        "だろう",
        "の",
        "る",
        "た",
        "う",
        "い",
    ]
    .iter()
    .any(|ending| before.ends_with(ending))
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
    fn a_japanese_answer_whose_end_asks_or_requests_without_a_mark_asks() {
        for answer in [
            "どうしますか。",
            "進めてよいでしょうか。",
            "変更しました。\n\nマージしてよいですか",
            "進めてよいか教えてください。",
            "再起動してください",
            "確認して下さい。",
            "再起動してください！",
            "マージしてよいですか。リリースはしません。",
            "変更しました。（進めてよいですか。）",
            "**マージしてよいですか**。",
            "どちらにしますか。\n\n- A\n- B",
            "これを実行してください。\n\n`just ci`",
            "- マージしてよいですか\n- リリースは行いません",
            "## 次に決めること\n\nマージしますか",
            "変更しました。（マージしてよいですか）。",
            "再起動してください!",
            "「進める」でよいですか。",
        ] {
            assert!(asks(answer), "{answer}");
        }
    }

    #[test]
    fn a_japanese_answer_that_only_tells_does_not() {
        for answer in [
            "確認しました。問題ありませんでした。",
            "マージされるまで待ちます。",
            "進めてよいか確認してから、マージしました。",
            "進めてよいか、確認しました。",
            "進めてよいか\n確認しました。",
            "**進めてよいか**確認しました。",
            "何が原因かは分かりません。",
            "原因は `a` か `b`。",
            "どうしますか。\n\nA にしました。",
            "出力です。\n\n```\nどうしますか。\n```",
            "画面の文言です。\n\n> 再起動してください。",
            "変更はわずか。",
            "原因が権限不足なのは確か。",
            "直したのはそのほか。",
            "- 直しました\n- いつか\n- 終わりです",
            "表示を「再起動してください。」に変更しました。",
            "変更後の文言は「再起動してください」。",
            "表示を「準備ができました。再起動してください。」に変更しました。",
            "『進めてよいですか』と聞かれたので、進めました。",
            "表示を「『設定』を開いてください。」に変更しました。",
        ] {
            assert!(!asks(answer), "{answer}");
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
