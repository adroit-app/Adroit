use super::*;
use tokio::io::{AsyncBufReadExt, BufReader, duplex};

#[tokio::test]
async fn option_queries_use_the_same_metadata_without_opening_a_conversation() {
    for supported in [false, true] {
        let meta = json!({"acpAdapter":{"permissions":"read_only"},"native":{"opaque":17}});
        let expected = meta.clone();
        let (host, agent) = duplex(1 << 16);
        let (read, mut write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        let task = tokio::spawn(async move {
            let mut requests = BufReader::new(agent_read).lines();
            let mut queried = false;
            while let Some(line) = requests.next_line().await.unwrap() {
                let request: Value = serde_json::from_str(&line).unwrap();
                let result = match request["method"].as_str().unwrap() {
                    "initialize" => {
                        json!({"protocolVersion":2,"capabilities":{"session":{"options":{}}},"_meta":{"acpAdapter":{"permissions":if supported{1}else{0},"instructions":"developer_message"}}})
                    }
                    "session/options" => {
                        assert!(supported);
                        assert_eq!(request["params"]["_meta"], expected);
                        queried = true;
                        json!({"configOptions":[],"_meta":{"native":{"kept":19}}})
                    }
                    _ => panic!("an options query must not open a conversation"),
                };
                agent_write
                    .write_all(
                        &adroit_protocol::session::line(
                            &json!({"jsonrpc":"2.0","id":request["id"],"result":result}),
                        )
                        .unwrap(),
                    )
                    .await
                    .unwrap();
            }
            queried
        });
        let mut lines = Lines::new(BufReader::new(read), 4096);
        let result = options_with_meta(
            &mut write,
            &mut lines,
            Path::new("/work"),
            None,
            Some(&meta),
        )
        .await;
        assert_eq!(result.is_ok(), supported);
        if supported {
            assert_eq!(result.unwrap().unwrap()["_meta"]["native"]["kept"], 19);
        }
        drop(write);
        drop(lines);
        assert_eq!(task.await.unwrap(), supported);
    }
}

#[tokio::test]
async fn launch_metadata_is_forwarded_and_permission_support_is_checked_before_opening() {
    for resume in [false, true] {
        for supported in [false, true] {
            for accepted in [false, true] {
                let meta = json!({"acpAdapter":{"permissions":{"custom":{"agent":"future-provider","native-policy":{"kept":17}}}},"other":{"opaque":[1,2,3]}});
                let expected = meta.clone();
                let (host, agent) = duplex(1 << 16);
                let (read, mut write) = tokio::io::split(host);
                let (agent_read, mut agent_write) = tokio::io::split(agent);
                let task = tokio::spawn(async move {
                    let mut requests = BufReader::new(agent_read).lines();
                    let mut opened = false;
                    while let Some(line) = requests.next_line().await.unwrap() {
                        let request: Value = serde_json::from_str(&line).unwrap();
                        let result = match request["method"].as_str().unwrap() {
                            "initialize" => {
                                json!({"protocolVersion":2,"_meta":{"acpAdapter":{"permissions":if supported {1}else{0}}}})
                            }
                            method => {
                                assert!(
                                    supported,
                                    "unsupported permissions must fail before a conversation is allocated"
                                );
                                assert_eq!(
                                    method,
                                    if resume {
                                        "session/resume"
                                    } else {
                                        "session/new"
                                    }
                                );
                                assert_eq!(request["params"]["_meta"], expected);
                                opened = true;
                                let mut response = json!({"sessionId":"native"});
                                if accepted {
                                    response["_meta"] = expected.clone();
                                }
                                response
                            }
                        };
                        agent_write
                            .write_all(
                                &adroit_protocol::session::line(
                                    &json!({"jsonrpc":"2.0","id":request["id"],"result":result}),
                                )
                                .unwrap(),
                            )
                            .await
                            .unwrap();
                    }
                    opened
                });
                let mut lines = Lines::new(BufReader::new(read), 4096);
                let opened = open_with_startup(
                    &mut write,
                    &mut lines,
                    Path::new("/work"),
                    resume.then_some("native"),
                    &[],
                    Startup {
                        meta: Some(&meta),
                        ..Default::default()
                    },
                )
                .await;
                assert_eq!(opened.is_ok(), supported && accepted);
                drop(write);
                drop(lines);
                assert_eq!(task.await.unwrap(), supported);
            }
        }
    }
}
