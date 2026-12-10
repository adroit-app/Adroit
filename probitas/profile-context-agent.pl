#!/usr/bin/env perl
# Each account exposes the same native id so a stale profile would resume the wrong context.
use strict;
use warnings;
use Cwd qw(getcwd);
use File::Basename qw(basename);
use JSON::PP;
$| = 1;
alarm 120;
my ($folder, $account_path) = @ARGV;
my $account = basename($account_path);
my $json = JSON::PP->new->canonical;
my $kept = 'profile-kept-shared';
my $session = '';
my %values;
sub emit { print $json->encode({jsonrpc => '2.0', %{$_[0]}}), "\n"; }
sub event {
    open my $log, '>>', "$folder/profile-context-events.jsonl" or die $!;
    print $log $json->encode({phase => $_[0], account => $account, account_path => $account_path, pid => $$, actual_cwd => getcwd(), %{$_[1] // {}}}), "\n";
    close $log;
}
sub options {
    return [{configId => 'account-model', name => "Model $account", type => 'select', currentValue => $values{'account-model'} // 'default', options => [{value => 'default', name => "Default $account"}, {value => 'chosen', name => "Chosen $account"}]}];
}
sub update { emit({method => 'session/update', params => {sessionId => $session, update => $_[0]}}); }
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    my $params = $request->{params} // {};
    if ($method eq 'initialize') {
        event('initialize');
        emit({id => $request->{id}, result => {protocolVersion => 2, capabilities => {session => {list => {}, resume => {}, options => {}, mcp => {stdio => {}}}}, _meta => {acpAdapter => {idle => 1}}}});
    } elsif ($method eq 'session/list') {
        event('list', {cwd => $params->{cwd}});
        emit({id => $request->{id}, result => {sessions => [{sessionId => $kept, cwd => $params->{cwd}, title => "Kept $account 日本語", updatedAt => '2026-12-01T00:00:00Z'}]}});
    } elsif ($method eq 'session/options') {
        event('options', {cwd => $params->{cwd}, session => $params->{sessionId}});
        emit({id => $request->{id}, result => {configOptions => options()}});
    } elsif ($method eq 'session/resume' || $method eq 'session/new') {
        $session = $method eq 'session/resume' ? $params->{sessionId} : "profile-new-$$";
        my $initial = $params->{configOptions} // [];
        for my $entry (@$initial) { $values{$entry->{configId}} = $entry->{value}; }
        event($method eq 'session/resume' ? 'resume' : 'new', {cwd => $params->{cwd}, session => $session, initial => $initial});
        emit({id => $request->{id}, result => {sessionId => $session, configOptions => options()}});
        update({sessionUpdate => 'state_update', state => 'idle', background => []});
    } elsif ($method eq 'session/prompt') {
        event('prompt', {session => $session, prompt => $params->{prompt}, values => {%values}});
        emit({id => $request->{id}, result => {messageId => "profile-prompt-$request->{id}"}});
        update({sessionUpdate => 'state_update', state => 'running'});
        update({sessionUpdate => 'agent_message', messageId => "profile-answer-$request->{id}", content => [{type => 'text', text => "RESUMED_$account"}]});
        update({sessionUpdate => 'state_update', state => 'idle', stopReason => 'end_turn', background => []});
    } elsif ($method eq '_acp-adapter/session/idle') {
        emit({id => $request->{id}, result => {idle => JSON::PP::true}});
    } else {
        event('unexpected', {method => $method});
        die "unexpected method: $method";
    }
}
