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
        emit({id => $request->{id}, result => {protocolVersion => 2, capabilities => {session => {mcp => {stdio => {}}}}}});
    } elsif ($method eq 'session/list') {
        emit({id => $request->{id}, result => {sessions => []}});
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        event('new', {requested => $request->{params}{cwd}});
        emit({id => $request->{id}, result => {sessionId => $session}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } elsif ($method eq 'session/prompt') {
        event('prompt', {prompt => $request->{params}{prompt}});
        emit({id => $request->{id}, result => {messageId => "m$request->{id}"}});
        update({sessionUpdate => 'state_update', state => 'running'});
        update({sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'SCRATCH_REPLY'}});
        update({sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []});
    } else {
        die "unexpected method: $method";
    }
}
