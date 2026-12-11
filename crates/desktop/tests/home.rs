use adroit_desktop::home_server;
use adroit_link::{Identity, local};

#[tokio::test]
async fn a_server_that_has_stopped_is_not_named_as_the_home_server() {
    let state = tempfile::tempdir().unwrap();
    local::publish(state.path(), &Identity::generate()).unwrap();

    let why = home_server(state.path()).await.unwrap_err();

    assert!(why.contains("not running"), "{why}");
}

#[tokio::test]
async fn a_server_that_listens_is_named_as_the_home_server() {
    let state = tempfile::tempdir().unwrap();
    let identity = Identity::generate();
    local::publish(state.path(), &identity).unwrap();
    let _listening = tokio::net::UnixListener::bind(state.path().join(local::SOCKET_FILE)).unwrap();

    let named = home_server(state.path()).await.unwrap();

    assert_eq!(named, local::server_in(state.path()).unwrap().to_string());
}
