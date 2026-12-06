#!/usr/bin/env perl
# A stand-in for `claude -p` in stream-json mode, for running the session host
# with acp-adapter inside it and no Claude Code: it answers each prompt with
# "echo: <text>", and `claude auth status` reports a login.
use strict;
use warnings;

$| = 1;
if (@ARGV && $ARGV[0] eq 'auth') {
    print qq({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}\n) if $ARGV[1] eq 'status';
    exit 0;
}
while (my $line = <STDIN>) {
    my ($uuid) = $line =~ /"uuid":"([^"]*)"/;
    my ($text) = $line =~ /"text":"([^"]*)"/;
    $uuid //= '';
    $text //= '';
    print qq({"type":"command_lifecycle","command_uuid":"$uuid","state":"started"}\n);
    print qq({"type":"assistant","message":{"id":"m-$uuid","content":[{"type":"text","text":"echo: $text"}]},"parent_tool_use_id":null}\n);
    print qq({"type":"result","subtype":"success","is_error":false,"stop_reason":"end_turn"}\n);
}
