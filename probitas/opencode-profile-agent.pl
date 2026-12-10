#!/usr/bin/env perl
# OpenCode speaks ACP v1 itself; the published wrapper exposes its turns as v2.
use strict;
use warnings;
use Cwd qw(getcwd);
use File::Basename qw(dirname);
use JSON::PP;
$| = 1;
alarm 120;
my $folder = dirname($0);
my $json = JSON::PP->new->canonical;
my $session = "owned-opencode-$$";
sub event {
    open my $log, '>>', "$folder/builtin-opencode.jsonl" or die $!;
    print $log $json->encode({phase => $_[0], pid => $$, cwd => getcwd(), home => $ENV{HOME}, %{$_[1] // {}}}), "\n";
    close $log;
}
sub emit { print $json->encode({jsonrpc => '2.0', %{$_[0]}}), "\n"; }
event('boot', {args => \@ARGV});
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    my $params = $request->{params} // {};
    if ($method eq 'initialize') {
        event('initialize');
        emit({id => $request->{id}, result => {protocolVersion => 1, agentCapabilities => {loadSession => JSON::PP::false, sessionCapabilities => {list => {}}}, agentInfo => {name => 'Owned OpenCode', version => '1'}}});
    } elsif ($method eq 'session/list') { emit({id => $request->{id}, result => {sessions => []}}); }
    elsif ($method eq 'session/new') { event('new', {requestedCwd => $params->{cwd}}); emit({id => $request->{id}, result => {sessionId => $session}}); }
    elsif ($method eq 'session/prompt') {
        my $text = join '', map { $_->{text} // '' } @{$params->{prompt} // []};
        event('prompt', {session => $params->{sessionId}, text => $text});
        emit({method => 'session/update', params => {sessionId => $session, update => {sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => "OPENCODE_ECHO: $text"}}}});
        emit({id => $request->{id}, result => {stopReason => 'end_turn'}});
    } elsif ($method eq 'session/cancel' || $method eq 'initialized') { }
    else { event('unexpected', {method => $method}); die "unexpected OpenCode ACP method: $method"; }
}
