//! The `github` stream: each request a window sends answered in turn.

use std::collections::VecDeque;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use adroit_link::{MAX_MESSAGE, Stream};
use adroit_protocol::github::{GithubReply, GithubRequest};

use crate::{Remote, choose, list, thread};

type Answering = Pin<Box<dyn Future<Output = GithubReply> + Send>>;

/// A future that can be sent, borrowing for `'a`.
pub type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// A folder a window names, as the version control keeping it tells of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Located {
    /// The root of the worktree holding it, where `gh` is run.
    pub root: PathBuf,
    /// Its repository's remotes, by name and URL.
    pub remotes: Vec<(String, String)>,
}

/// Finds the repository a window's folder lies in, for the version control
/// keeping it to tell.
pub trait Repositories: Send + Sync {
    /// The repository the absolute `path` lies in, or why none was found.
    fn locate<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<Located, String>>;
}

/// The most requests waiting their turn. A window that asks more is cut
/// off: one that waits for its answers never comes near it, and not reading
/// the stream instead would miss the window leaving.
const WAITING: usize = 8;

/// Serves one `github` stream until the window ends it. A request still
/// being answered when the window leaves is given up, and the `gh` it waits
/// on with it.
pub async fn serve(mut stream: Stream, repositories: Arc<dyn Repositories>) {
    let mut asked = VecDeque::new();
    let mut answering: Option<Answering> = None;
    loop {
        if answering.is_none()
            && let Some(request) = asked.pop_front()
        {
            answering = Some(Box::pin(answer(request, repositories.clone())));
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

async fn answer(request: GithubRequest, repositories: Arc<dyn Repositories>) -> GithubReply {
    let failed = |reason: String| GithubReply::Failed { reason };
    match request {
        GithubRequest::List { path, listing } => {
            let (root, remote) = match on_github(&*repositories, &path).await {
                Ok(found) => found,
                Err(reason) => return failed(reason),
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
            let (root, remote) = match on_github(&*repositories, &path).await {
                Ok(found) => found,
                Err(reason) => return failed(reason),
            };
            match thread(&root, &remote.slug, listing, number).await {
                Ok(thread) => GithubReply::Thread {
                    thread: Box::new(thread),
                },
                Err(reason) => failed(reason),
            }
        }
    }
}

/// The root of the worktree holding `path`, which `gh` is run in, and the
/// remote on GitHub its pull requests and issues are read of.
async fn on_github(
    repositories: &dyn Repositories,
    path: &str,
) -> Result<(PathBuf, Remote), String> {
    if !Path::new(path).is_absolute() {
        return Err(format!("{path} is not an absolute path"));
    }
    let located = repositories.locate(path).await?;
    let remote = choose(&located.remotes).ok_or("the repository has no remote on GitHub")?;
    Ok((located.root, remote))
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

    struct Kept(Vec<(String, String)>);

    impl Repositories for Kept {
        fn locate<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<Located, String>> {
            Box::pin(async move {
                Ok(Located {
                    root: PathBuf::from(path),
                    remotes: self.0.clone(),
                })
            })
        }
    }

    #[tokio::test]
    async fn a_relative_path_or_a_repository_off_github_is_refused() {
        let on = Kept(vec![("origin".into(), "git@github.com:o/r.git".into())]);
        let off = Kept(vec![("origin".into(), "git@gitlab.com:o/r.git".into())]);

        let found = on_github(&on, "/w").await;
        let relative = on_github(&on, "src").await;
        let elsewhere = on_github(&off, "/w").await;

        assert_eq!(found.unwrap().1.slug, "o/r");
        assert!(relative.is_err());
        assert!(elsewhere.is_err());
    }
}
