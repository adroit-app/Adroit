#!/usr/bin/env perl
# A stand-in ACP agent for the session host's tests. It answers initialize
# and opens one session, `fake-1`; each prompt is answered with one update,
# one permission request, and, once that is answered, the end of the turn.
# With `notify`, it tells an update while it opens the session; with
# `refuse`, it refuses to open one. With `deaf`, it reads nothing more once
# the session is open. With `big=N`, each prompt is first answered with an
# update N bytes long. Each prompt's first update names, as `mcp`, the MCP
# servers the session was opened with, and as `account` its FAKE_ACCOUNT. It keeps one earlier session, `kept-1`, which
# `session/list` names and `session/resume` opens, replaying one update.
# With `edits=PATH`, each prompt is first answered with an edit of that file.
# With `asks`, it runs a turn by itself that ends with a question.
# With `session-bytes=N`, the session it opens has an id N bytes long instead;
# with `early-tui`, it answers the request for its native interface once it
# knows the request's id, and reads nothing more.
use strict;
use warnings;
use JSON::PP;
use Cwd qw(getcwd);

$| = 1;
my $json = JSON::PP->new->canonical;
my %waiting;    # permission id => prompt id it holds up
my $asked = 0;
my @mcp;      # names of the MCP servers the session was opened with
my %mode = map { /^([^=]+)=(.*)$/ ? ($1 => $2) : ($_ => 1) } @ARGV;
my $session = $mode{'session-bytes'} ? 's' x $mode{'session-bytes'} : 'fake-1';

# Run with no session host to end it, it would outlive the test; it ends
# by itself, and its host with it, once nothing has reached it for a while.
# A bound on its whole life would instead cut short a test that keeps it
# busy, such as one carrying a prompt of many megabytes in a debug build.
my $unread = '';
sub next_line {
    my $searched = 0;
    while (1) {
        my $end = index($unread, "\n", $searched);
        if ($end >= 0) {
            alarm 0;
            return substr($unread, 0, $end + 1, '');
        }
        $searched = length $unread;
        alarm 30;
        my $read = sysread(STDIN, $unread, 1 << 16, length $unread);
        if ($mode{'early-tui'} && $unread =~ /"id":"(adroit-host-native-[0-9]+)"/) {
            print $json->encode({jsonrpc => '2.0', id => $1, result => {terminal => {command => 'native-agent'}}}), "\n";
            sleep 30;
        }
        next if $read;
        alarm 0;
        return length $unread ? substr($unread, 0, length $unread, '') : undef;
    }
}

while (defined(my $line = next_line())) {
    my $msg = $json->decode($line);
    my $method = $msg->{method} // '';
    if ($method eq 'initialize') {
        my $initialized = {protocolVersion => 2, agentInfo => {name => 'fake', version => '0'}, capabilities => {session => {mcp => {stdio => {}}}}};
        $initialized->{_meta} = {acpAdapter => {checkpoint => 1, $mode{moved} ? (checkpointMove => 1) : ()}} if $mode{checkpoint};
        $initialized->{_meta}{acpAdapter}{idle} = 1 if $mode{'idle-query'};
        $initialized->{_meta}{acpAdapter}{tui} = 1 if $mode{tui};
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => $initialized}), "\n";
    } elsif ($method eq 'session/new') {
        if ($mode{refuse}) {
            print $json->encode({jsonrpc => '2.0', id => $msg->{id}, error => {code => -32000, message => 'no session for you'}}), "\n";
            next;
        }
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => 'commands'}}), "\n" if $mode{notify};
        @mcp = map { $_->{name} } @{ $msg->{params}{mcpServers} // [] };
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {sessionId => $session, cwd => $msg->{params}{cwd}}}), "\n";
        select undef, undef, undef, $mode{'idle-delay'} if $mode{'idle-delay'};
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => $session, update => {sessionUpdate => 'state_update', state => 'idle', background => []}}}), "\n" if $mode{idle};
        if ($mode{asks}) {
            for my $update ({sessionUpdate => 'state_update', state => 'running', background => []},
                {sessionUpdate => 'agent_message_chunk', messageId => 'a', content => {type => 'text', text => 'Shall I go on?'}},
                {sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []}) {
                print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => $session, update => $update}}), "\n";
            }
        }
        sleep 30 if $mode{deaf};
    } elsif ($method eq 'session/list') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {sessions => [{sessionId => 'kept-1', cwd => $msg->{params}{cwd}, title => 'earlier'}]}}), "\n";
    } elsif ($method eq 'session/resume') {
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => $msg->{params}{sessionId}, said => 'before'}}), "\n" if exists $msg->{params}{replayFrom};
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {}}), "\n";
    } elsif ($method eq '_acp-adapter/session/idle') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {idle => keys(%waiting) ? JSON::PP::false : JSON::PP::true}}), "\n";
    } elsif ($method eq '_acp-adapter/session/checkpoint') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {checkpoint => 'opaque'}}), "\n";
    } elsif ($method eq '_acp-adapter/session/tui') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {terminal => {
            sessionId => 'fake-1', command => 'native-agent', args => ['resume', 'fake-1'],
            cwd => getcwd(), env => [{name => 'ACCOUNT', value => 'native-private-account'}]
        }}}), "\n";
    } elsif ($method eq '_acp-adapter/session/restore') {
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => {sessionUpdate => 'state_update', state => 'idle', background => []}}}), "\n" if $mode{'restore-notify'};
        die "invalid checkpoint" unless $msg->{params}{checkpoint} eq 'opaque' && $msg->{params}{sessionId} eq 'fake-1';
        die 'not the folder it was opened in' if $mode{moved} && ($msg->{params}{cwd} // '') ne '/was/here';
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {configOptions => []}}), "\n";
    } elsif ($method eq 'session/prompt') {
        if ($mode{states}) {
            print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {messageId => "m" . $msg->{id}}}), "\n";
            print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => {sessionUpdate => 'state_update', state => 'running'}}}), "\n";
        }
        if ($mode{words}) {
            for (1..$mode{words}) {
                print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => {sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'x' x (1024 * 1024)}}}}), "\n";
            }
        }

        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => {sessionUpdate => 'tool_call_update', toolCallId => 'e1', kind => 'edit', status => 'completed', locations => [{path => $mode{edits}}]}}}), "\n" if $mode{edits};
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {pad => 'x' x $mode{big}}}), "\n" if $mode{big};
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {text => "thinking", cwd => getcwd(), account => $ENV{FAKE_ACCOUNT}, mcp => [@mcp]}}), "\n";
        my $ask = 'p' . ++$asked;
        $waiting{$ask} = $msg->{id};
        next if $mode{'until-cancelled'};
        print $json->encode({jsonrpc => '2.0', id => $ask, method => 'session/request_permission', params => {}}), "\n";
    } elsif ($method eq 'session/cancel') {
        %waiting = ();
        print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => {sessionUpdate => 'state_update', state => 'idle', stopReason => 'cancelled', background => []}}}), "\n";
    } elsif (!exists $msg->{method} && exists $waiting{$msg->{id}}) {
        my $prompt = delete $waiting{$msg->{id}};
        if ($mode{states}) {
            print $json->encode({jsonrpc => '2.0', method => 'session/update', params => {sessionId => 'fake-1', update => {sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn'}}}), "\n";
        } else {
        my $result = {stopReason => 'end_turn'};
        $result->{pad} = 'x' x $mode{'reply-bytes'} if $mode{'reply-bytes'};
        print $json->encode({jsonrpc => '2.0', id => $prompt, result => $result}), "\n";
        }
    }
}
