#!/usr/bin/env perl
# Each launch opens a distinct native conversation, even with the same profile.
use strict;
use warnings;
use JSON::PP;
$| = 1;
alarm 15;
my $json = JSON::PP->new->canonical;
my $waiting = 0;
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    my $result;
    if ($method eq 'initialize') {
        $result = {protocolVersion => 2, capabilities => {session => {mcp => {stdio => {}}, list => {}}}, _meta => {acpAdapter => {idle => 1}}};
    } elsif ($method eq 'session/list') {
        $result = {sessions => [{sessionId => 'kept-shared', cwd => $request->{params}{cwd}, title => 'A kept profile conversation'}]};
    } elsif ($method eq 'session/new') {
        $result = {sessionId => "profile-$$", cwd => $request->{params}{cwd}};
    } elsif ($method eq 'session/resume') {
        $result = {sessionId => $request->{params}{sessionId}, cwd => $request->{params}{cwd}};
    } elsif ($method eq '_acp-adapter/session/idle') {
        $result = {idle => $waiting ? JSON::PP::false : JSON::PP::true};
    } elsif ($method eq 'session/prompt') {
        $waiting = 1;
        print $json->encode({jsonrpc => '2.0', id => "approval-$$", method => 'session/request_permission', params => {}}), "\n";
        next;
    } else {
        die "unexpected profile request: $method";
    }
    print $json->encode({jsonrpc => '2.0', id => $request->{id}, result => $result}), "\n";
}
