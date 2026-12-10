#!/usr/bin/env perl
# Only owned cwd and prompt text are recorded, never ACP transport credentials.
use strict;
use warnings;
use Cwd qw(getcwd);
use JSON::PP;
$| = 1;
alarm 120;
my $json = JSON::PP->new->canonical;
my $file = $ARGV[0];
my $session = "scratch-$$";
my ($opened, $pending, $running, $idle, $generation) = (0, 0, 0, 0, 0);
sub emit { print $json->encode({jsonrpc => '2.0', %{$_[0]}}), "\n"; }
sub event {
    open my $log, '>>', $file or die $!;
    print $log $json->encode({phase => $_[0], pid => $$, cwd => getcwd(), %{$_[1] // {}}}), "\n";
    close $log;
}
sub update { emit({method => 'session/update', params => {sessionId => $session, update => $_[0]}}); }
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    if ($method eq 'initialize') {
        emit({id => $request->{id}, result => {protocolVersion => 2, capabilities => {session => {mcp => {stdio => {}}}}, _meta => {acpAdapter => {checkpoint => 1, idle => 1}}}});
    } elsif ($method eq 'session/list') {
        emit({id => $request->{id}, result => {sessions => []}});
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        ($opened, $pending, $running, $idle) = (1, 0, 0, 1);
        event('new', {requested => $request->{params}{cwd}});
        emit({id => $request->{id}, result => {sessionId => $session}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } elsif ($method eq 'session/prompt') {
        ($pending, $running, $idle) = (1, 0, 0);
        ++$generation;
        event('prompt', {prompt => $request->{params}{prompt}});
        emit({id => $request->{id}, result => {messageId => "m$request->{id}"}});
        ($pending, $running) = (0, 1);
        update({sessionUpdate => 'state_update', state => 'running'});
        update({sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'SCRATCH_REPLY'}});
        ($running, $idle) = (0, 1);
        update({sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []});
    } elsif ($method eq '_acp-adapter/session/idle') {
        my $ready = $opened && $idle && !$pending && !$running && ($request->{params}{sessionId} // '') eq $session;
        emit({id => $request->{id}, result => {idle => $ready ? JSON::PP::true : JSON::PP::false}});
    } elsif ($method eq '_acp-adapter/session/checkpoint') {
        if ($opened && $idle && !$pending && !$running && ($request->{params}{sessionId} // '') eq $session) {
            emit({id => $request->{id}, result => {checkpoint => "scratch-private-$session-$generation"}});
        } else {
            emit({id => $request->{id}, error => {code => -32000, message => 'the fixture session is not idle'}});
        }
    } else {
        die "unexpected method: $method";
    }
}
