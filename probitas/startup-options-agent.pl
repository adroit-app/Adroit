#!/usr/bin/env perl
# This fixture records only owned startup choices and prompts, never ACP credentials.
use strict;
use warnings;
use Cwd qw(getcwd);
use JSON::PP;
use Time::HiRes qw(usleep);
$| = 1;
alarm 120;
my ($folder, $supported, $nonce) = @ARGV;
my $json = JSON::PP->new->canonical;
my $session = "startup-$$";
my %values;
my $context = 'scratch';
sub emit { print $json->encode({jsonrpc => '2.0', %{$_[0]}}), "\n"; }
sub event {
    open my $log, '>>', "$folder/startup-events.jsonl" or die $!;
    print $log $json->encode({phase => $_[0], pid => $$, %{$_[1] // {}}}), "\n";
    close $log;
}
sub context {
    my ($cwd) = @_;
    return $cwd =~ m{/(slow|fast|preview-one|preview-two)$} ? $1 : 'scratch';
}
sub choices {
    my ($ctx) = @_;
    return [
        {configId => "engine-$ctx", name => "Engine $nonce $ctx", type => 'select', currentValue => $values{"engine-$ctx"} // 'swift', options => [
            {groupId => 'everyday', name => "Everyday $nonce", options => [{value => 'swift', name => "Swift $nonce"}]},
            {groupId => 'deep', name => "Deep $nonce", options => [{value => 'deliberate', name => "Deliberate $nonce"}]},
        ]},
        {configId => "policy-$ctx", name => "Policy $nonce $ctx", type => 'select', currentValue => $values{"policy-$ctx"} // 'ask', options => [
            {value => 'ask', name => "Ask $nonce"}, {value => 'review', name => "Review $nonce"},
        ]},
        {configId => "trace-$ctx", name => "Trace $nonce $ctx", type => 'boolean', currentValue => $values{"trace-$ctx"} // JSON::PP::false},
        {configId => "retain-$ctx", name => "Retain $nonce $ctx", type => 'boolean', currentValue => $values{"retain-$ctx"} // JSON::PP::true},
    ];
}
sub update { emit({method => 'session/update', params => {sessionId => $session, update => $_[0]}}); }
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    my $params = $request->{params} // {};
    if ($method eq 'initialize') {
        event('initialize', {supported => $supported ? JSON::PP::true : JSON::PP::false});
        my $capabilities = {session => {mcp => {stdio => {}}}};
        $capabilities->{session}{options} = {} if $supported;
        emit({id => $request->{id}, result => {protocolVersion => 2, capabilities => $capabilities}});
    } elsif ($method eq 'session/list') {
        event('list');
        emit({id => $request->{id}, result => {sessions => []}});
    } elsif ($method eq 'session/options') {
        die "options were requested without capability" unless $supported;
        my $ctx = context($params->{cwd});
        event('options_requested', {cwd => $params->{cwd}, context => $ctx});
        if ($ctx eq 'slow') {
            usleep(10000) until -e "$folder/allow-slow";
        }
        emit({id => $request->{id}, result => {configOptions => choices($ctx)}});
        event('options_replied', {context => $ctx});
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        $context = context($params->{cwd});
        my $initial = $params->{configOptions} // [];
        for my $entry (@$initial) { $values{$entry->{configId}} = $entry->{value}; }
        event('setup', {cwd => $params->{cwd}, actualCwd => getcwd(), context => $context, initial => $initial, values => {%values}});
        emit({id => $request->{id}, result => {sessionId => $session, ($supported ? (configOptions => choices($context)) : ())}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } elsif ($method eq 'session/prompt') {
        event('prompt', {context => $context, values => {%values}, prompt => $params->{prompt}});
        emit({id => $request->{id}, result => {messageId => "message-$request->{id}"}});
        update({sessionUpdate => 'state_update', state => 'running'});
        update({sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'STARTUP_OPTIONS_READY'}});
        update({sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []});
    } else {
        event('unexpected', {method => $method});
        die "unexpected method: $method";
    }
}
