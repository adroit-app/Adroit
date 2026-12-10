#!/usr/bin/env perl
# A real ACP peer fixture: gates hold root turns while stdin remains responsive.
use strict;
use warnings;
use Cwd qw(getcwd);
use IO::Select;
use JSON::PP;
$| = 1;
alarm 120;
my ($file, $folder) = @ARGV;
my $json = JSON::PP->new->canonical;
my $session = "peer-$$";
my ($opened, $pending, $turn) = (0, 0, 0);
my $active;
my $buffer = '';
my $select = IO::Select->new(\*STDIN);
sub emit { print $json->encode({jsonrpc => '2.0', %{$_[0]}}), "\n"; }
sub event {
    open my $log, '>>', $file or die $!;
    print $log $json->encode({phase => $_[0], pid => $$, cwd => getcwd(), %{$_[1] // {}}}), "\n";
    close $log;
}
sub update { emit({method => 'session/update', params => {sessionId => $session, update => $_[0]}}); }
sub finish {
    my $done = $active->{turn};
    $active = undef;
    update({sessionUpdate => 'agent_message', messageId => "peer-answer-$done", content => [{type => 'text', text => "PEER_TURN_${done}_DONE"}]});
    event('finished', {turn => $done});
    update({sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []});
}
sub request {
    my ($request) = @_;
    my $method = $request->{method} // '';
    my $params = $request->{params} // {};
    if ($method eq 'initialize') {
        emit({id => $request->{id}, result => {protocolVersion => 2, capabilities => {session => {mcp => {stdio => {}}}}, _meta => {acpAdapter => {idle => 1}}}});
    } elsif ($method eq 'session/list') {
        emit({id => $request->{id}, result => {sessions => []}});
    } elsif ($method eq 'session/new') {
        $opened = 1;
        emit({id => $request->{id}, result => {sessionId => $session}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } elsif ($method eq '_acp-adapter/session/idle') {
        my $ready = $opened && !$active && !$pending && $buffer !~ /"method"\s*:\s*"session\/prompt"/ && ($params->{sessionId} // '') eq $session;
        event('idle_boundary', {idle => $ready ? JSON::PP::true : JSON::PP::false});
        emit({id => $request->{id}, result => {idle => $ready ? JSON::PP::true : JSON::PP::false}});
    } elsif ($method eq 'session/prompt') {
        if ($active) {
            event('overlap', {prompt => $params->{prompt}});
            emit({id => $request->{id}, error => {code => -32000, message => 'a root turn is still running'}});
            return;
        }
        $pending = 1;
        ++$turn;
        my $blocks = $params->{prompt} // [];
        my $text = join '', map { $_->{text} // '' } @$blocks;
        my $gated = $text =~ /HOLD_ROOT|Adroit peer message|^\[user\] Adroit reviewed words\./;
        event('received', {turn => $turn, prompt => $blocks, idempotencyKey => $params->{idempotencyKey}, gated => $gated ? JSON::PP::true : JSON::PP::false});
        emit({id => $request->{id}, result => {messageId => "peer-user-$turn"}});
        update({sessionUpdate => 'user_message', messageId => "peer-user-$turn", content => $blocks});
        $active = {turn => $turn, gated => $gated};
        $pending = 0;
        update({sessionUpdate => 'state_update', state => 'running'});
        finish() unless $gated;
    } else {
        event('unexpected', {method => $method});
        die "unexpected method: $method";
    }
}
while (1) {
    if ($active && -e "$folder/allow-turn-$active->{turn}") { finish(); }
    next unless $select->can_read(0.02);
    my $count = sysread STDIN, my $chunk, 8192;
    last unless $count;
    $buffer .= $chunk;
    while ($buffer =~ s/^(.*?\n)//) { request($json->decode($1)); }
}
