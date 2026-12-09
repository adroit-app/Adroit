#!/usr/bin/env perl
# A real ACP wire fixture whose only turn waits for an unanswered permission.
use strict;
use warnings;
use JSON::PP;
$| = 1;
alarm 120;
my $json = JSON::PP->new->canonical;
my $waiting;
sub emit { print $json->encode($_[0]), "\n"; }
sub update { emit({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'picker-1', update => $_[0]}}); }
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    if ($method eq 'initialize') {
        emit({jsonrpc => '2.0', id => $request->{id}, result => {protocolVersion => 2, capabilities => {session => {mcp => {stdio => {}}}}}});
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        emit({jsonrpc => '2.0', id => $request->{id}, result => {sessionId => 'picker-1'}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } elsif ($method eq 'session/list') {
        emit({jsonrpc => '2.0', id => $request->{id}, result => {sessions => []}});
    } elsif ($method eq 'session/prompt') {
        $waiting = $request->{id};
        update({sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'Picker test awaiting permission'}});
        emit({jsonrpc => '2.0', id => 'picker-permission', method => 'session/request_permission', params => {
            sessionId => 'picker-1', title => 'Picker test command', subject => {type => 'tool_call', toolCall => {toolCallId => 'picker-tool', title => 'Picker test command', kind => 'execute', status => 'pending', content => []}},
            options => [{optionId => 'allow-once', name => 'Allow once', kind => 'allow_once'}, {optionId => 'reject-once', name => 'Reject once', kind => 'reject_once'}]
        }});
    } elsif (!exists $request->{method} && ($request->{id} // '') eq 'picker-permission') {
        emit({jsonrpc => '2.0', id => $waiting, result => {stopReason => 'end_turn'}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } else {
        die "unexpected method: $method";
    }
}
