#!/usr/bin/env perl
# The owned Pi RPC stand-in follows the published adapter's process fixture shapes.
use strict;
use warnings;
use Cwd qw(getcwd);
use File::Basename qw(dirname);
use JSON::PP;
$| = 1;
alarm 120;
my $folder = dirname($0);
my $json = JSON::PP->new->canonical;
my $session = '';
my $model = {provider => 'fixture', id => 'owned-1', name => 'Owned Pi model', reasoning => JSON::PP::true};
for (my $i = 0; $i < @ARGV; $i++) { $session = $ARGV[$i + 1] if $ARGV[$i] eq '--session-id'; }
sub event {
    open my $log, '>>', "$folder/builtin-pi.jsonl" or die $!;
    print $log $json->encode({phase => $_[0], pid => $$, cwd => getcwd(), home => $ENV{HOME}, %{$_[1] // {}}}), "\n";
    close $log;
}
sub emit { print $json->encode($_[0]), "\n"; }
sub respond {
    my ($request, $data) = @_;
    emit({id => $request->{id}, type => 'response', command => $request->{type}, success => JSON::PP::true, defined $data ? (data => $data) : ()});
}
event('boot', {args => \@ARGV});
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $type = $request->{type} // '';
    if ($type eq 'get_state') { respond($request, {sessionId => $session, model => $model, thinkingLevel => 'medium', isStreaming => JSON::PP::false}); }
    elsif ($type eq 'get_available_models') { respond($request, {models => [$model]}); }
    elsif ($type eq 'get_available_thinking_levels') { respond($request, {levels => ['off', 'low', 'medium', 'high']}); }
    elsif ($type eq 'get_commands') { respond($request, {commands => []}); }
    elsif ($type eq 'get_session_stats') { respond($request, {cost => 0, contextUsage => {tokens => 10, contextWindow => 1000}}); }
    elsif ($type eq 'set_model') { $model->{provider} = $request->{provider}; $model->{id} = $request->{modelId}; respond($request, $model); }
    elsif ($type eq 'set_thinking_level') { respond($request); }
    elsif ($type eq 'prompt') {
        my $text = $request->{message};
        event('prompt', {session => $session, text => $text});
        respond($request, {disposition => 'started'});
        emit({type => 'agent_start'});
        emit({type => 'message_start', message => {role => 'assistant', content => []}});
        emit({type => 'message_update', assistantMessageEvent => {type => 'text_delta', delta => "PI_ECHO: $text"}});
        emit({type => 'message_end', message => {role => 'assistant', content => [{type => 'text', text => "PI_ECHO: $text"}], stopReason => 'stop'}});
        emit({type => 'agent_end', messages => []});
        emit({type => 'agent_settled', aborted => JSON::PP::false});
    } elsif ($type eq 'abort') { respond($request); }
    else { event('unexpected', {type => $type}); die "unexpected Pi RPC command: $type"; }
}
