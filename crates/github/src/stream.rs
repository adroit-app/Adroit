//! The `github` stream: each request a window sends answered in turn.

use std::collections::VecDeque;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;

use adroit_link::{MAX_MESSAGE, Stream};
use adroit_protocol::github::{GithubReply, GithubRequest};
use adroit_vcs::Repo;

use crate::{list, remote, thread};

type Answering = Pin<Box<dyn Future<Output = GithubReply> + Send>>;

/// The most requests waiting their turn. A window that asks more is cut
/// off: one that waits for its answers never comes near it, and not reading
/// the stream instead would miss the window leaving.
const WAITING: usize = 8;

/// Serves one `github` stream until the window ends it. A request still
/// being answered when the window leaves is given up, and the `gh` it waits
/// on with it.
pub async fn serve(mut stream: Stream) {
    let mut asked = VecDeque::new();
    let mut answering: Option<Answering> = None;
    loop {
        if answering.is_none()
            && let Some(request) = asked.pop_front()
        {
            answering = Some(Box::pin(answer(request)));
        }
        tokio::select! {
            message = stream.recv() => match message {
                Ok(Some(message)) => match serde_json::from_slice::<GithubRequest>(&message) {
                    Ok(_) if asked.len() >= WAITING => {
                        stream.reset("too many requests waiting");
                        return;
                    }
                    Ok(request) => asked.push_back(request),
                    Err(_) => {
                        stream.reset("the request does not read");
                        return;
                    }
                },
                Ok(None) => {
                    stream.finish();
                    return;
                }
                Err(_) => return,
            },
            reply = async { answering.as_mut().expect("guarded").await }, if answering.is_some() => {
                answering = None;
                if stream.send(fitted(reply, MAX_MESSAGE)).await.is_err() {
                    return;
                }
            }
        }
    }
}

async fn answer(request: GithubRequest) -> GithubReply {
    let failed = |reason: String| GithubReply::Failed { reason };
    match request {
        GithubRequest::List { path, listing } => {
            let root = match root(&path) {
                Ok(root) => root,
                Err(reason) => return failed(reason),
            };
            let Some(remote) = remote(&root).await else {
                return failed("the repository has no remote on GitHub".into());
            };
            match list(&root, &remote.slug, listing).await {
                Ok(items) => GithubReply::Listed {
                    slug: remote.slug,
                    items,
                },
                Err(reason) => failed(reason),
            }
        }
        GithubRequest::Thread {
            path,
            listing,
            number,
        } => {
            let root = match root(&path) {
                Ok(root) => root,
                Err(reason) => return failed(reason),
            };
            match thread(&root, listing, number).await {
                Ok(thread) => GithubReply::Thread {
                    thread: Box::new(thread),
                },
                Err(reason) => failed(reason),
            }
        }
    }
}

/// The root of the worktree holding `path`, which `gh` and git are run in.
fn root(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(format!("{} is not an absolute path", path.display()));
    }
    Ok(Repo::open(path).path().to_path_buf())
}

/// `reply` encoded within `bound` bytes: a thread too large for it is sent
/// without its images, then without its files' patches too, before it is
/// given up.
fn fitted(reply: GithubReply, bound: usize) -> Vec<u8> {
    let encode = |reply: &GithubReply| serde_json::to_vec(reply).expect("a reply encodes");
    let encoded = encode(&reply);
    if encoded.len() <= bound {
        return encoded;
    }
    let GithubReply::Thread { mut thread } = reply else {
        return encode(&GithubReply::Failed {
            reason: "the answer is too large to send".into(),
        });
    };
    thread.images.clear();
    let encoded = encode(&GithubReply::Thread {
        thread: thread.clone(),
    });
    if encoded.len() <= bound {
        return encoded;
    }
    for file in &mut thread.files {
        file.patch = None;
    }
    let encoded = encode(&GithubReply::Thread { thread });
    if encoded.len() <= bound {
        return encoded;
    }
    encode(&GithubReply::Failed {
        reason: "the thread is too large to send".into(),
    })
}

#[cfg(test)]
mod tests {
    use adroit_protocol::github::{FileChange, Image, Post, Thread};

    use super::*;

    fn thread(image: usize, patch: usize, body: usize) -> GithubReply {
        GithubReply::Thread {
            thread: Box::new(Thread {
                body: Post {
                    body: "b".repeat(body),
                    ..Post::default()
                },
                images: vec![Image {
                    address: "https://x/a.png".into(),
                    mime_type: "image/png".into(),
                    data: "i".repeat(image),
                }],
                files: vec![FileChange {
                    path: "a.rs".into(),
                    patch: Some("p".repeat(patch)),
                    ..FileChange::default()
                }],
                ..Thread::default()
            }),
        }
    }

    fn read(encoded: &[u8]) -> GithubReply {
        serde_json::from_slice(encoded).unwrap()
    }

    #[test]
    fn a_reply_within_the_bound_goes_as_it_is() {
        let reply = thread(10, 10, 10);
        assert_eq!(read(&fitted(reply.clone(), 4096)), reply);
    }

    #[test]
    fn a_thread_too_large_loses_its_images_first_and_then_its_patches() {
        let GithubReply::Thread {
            thread: lost_images,
        } = read(&fitted(thread(4000, 100, 10), 2048))
        else {
            panic!("not a thread");
        };
        assert!(lost_images.images.is_empty());
        assert!(lost_images.files[0].patch.is_some());

        let GithubReply::Thread { thread: lost_both } = read(&fitted(thread(4000, 4000, 10), 2048))
        else {
            panic!("not a thread");
        };
        assert!(lost_both.images.is_empty());
        assert_eq!(lost_both.files[0].patch, None);
        assert_eq!(lost_both.files[0].path, "a.rs");
    }

    #[test]
    fn a_thread_too_large_even_bare_is_given_up_saying_why() {
        assert!(matches!(
            read(&fitted(thread(10, 10, 4000), 2048)),
            GithubReply::Failed { .. }
        ));
    }

    #[test]
    fn a_relative_path_is_refused() {
        assert!(root("src").is_err());
    }
}
