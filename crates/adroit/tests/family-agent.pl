#!/usr/bin/env perl
# An agent that ends each turn with what it was told, after asking for leave
# when it is told to ask.
use strict;
use warnings;
use JSON::PP;
use Cwd qw(getcwd);
$| = 1;
alarm 60;
my $json = JSON::PP->new->canonical;
my ($session, $turn, $asking) = ("family-$$", 0, 0);

sub say_json { print $json->encode({jsonrpc => '2.0', @_}), "\n"; }
sub update { say_json(method => 'session/update', params => {sessionId => $session, update => {@_}}); }
sub finish {
    update(sessionUpdate => 'agent_message', messageId => "said-$turn", content => [{type => 'text', text => shift}]);
    update(sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []);
}

while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    if (!$method) {
        next unless $asking;
        $asking = 0;
        update(sessionUpdate => 'state_update', state => 'running');
        finish("Answered: $request->{result}{outcome}{optionId}");
        next;
    }
    my $result = {};
    if ($method eq 'initialize') {
        $result = {protocolVersion => 2, capabilities => {session => {mcp => {stdio => {}}}}, _meta => {acpAdapter => {idle => 1, checkpoint => 1, checkpointMove => 1}}};
    } elsif ($method eq 'session/new') {
        $result = {sessionId => $session};
    } elsif ($method eq 'session/resume') {
        $session = $request->{params}{sessionId};
        $result = {sessionId => $session};
    } elsif ($method eq '_acp-adapter/session/checkpoint') {
        $result = {checkpoint => getcwd()};
    } elsif ($method eq '_acp-adapter/session/restore') {
        # As the adapter does, it takes a checkpoint only from where it was taken.
        die 'a checkpoint of another folder' unless $request->{params}{checkpoint} eq ($request->{params}{cwd} // getcwd());
        if (getcwd() =~ m{/refused(-[^/]*)?$}) {
            if ($1) { open my $notes, '>', 'notes.txt' or die $!; }
            say_json(id => $request->{id}, error => {code => -32000, message => 'the model is not offered here'});
            next;
        }
        $result = {configOptions => []};
    } elsif ($method eq '_acp-adapter/session/idle') {
        $result = {idle => $asking ? JSON::PP::false : JSON::PP::true};
    } elsif ($method eq 'session/prompt') {
        $turn++;
        my $text = $request->{params}{prompt}[-1]{text};
        say_json(id => $request->{id}, result => {messageId => "prompt-$$-$turn"});
        update(sessionUpdate => 'state_update', state => 'running');
        if ($text =~ /^ask/) {
            $asking = 1;
            say_json(id => "leave-$turn", method => 'session/request_permission', params => {
                sessionId => $session, title => 'Run the tests', options => [
                    {optionId => 'allow', name => 'Allow', kind => 'allow_once'},
                    {optionId => 'always', name => 'Always allow', kind => 'allow_always'},
                ]});
        } else {
            finish("Took in: " . substr($text, 0, 40) . ' in ' . getcwd());
        }
        next;
    }
    say_json(id => $request->{id}, result => $result) if defined $request->{id};
}
