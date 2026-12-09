#!/usr/bin/env perl
# An isolated fake ACP/native writer, with no provider login or credentials.
use strict;
use warnings;
use JSON::PP;
use Fcntl qw(:flock);
use Cwd qw(getcwd);
use File::Spec;
$| = 1;
my ($mode, $directory) = @ARGV;
my $json = JSON::PP->new->canonical;
open my $writer, '>>', File::Spec->catfile($directory, 'writer.lock') or die $!;
flock($writer, LOCK_EX | LOCK_NB) or die "a writer already owns this conversation";
my $exit_file = File::Spec->catfile($directory, 'exit-native');
sub event {
    open my $file, '>>', File::Spec->catfile($directory, 'native-events.jsonl') or die $!;
    print $file $json->encode({ phase => $_[0], pid => $$ }), "\n";
    close $file;
}
if ($mode eq 'ui') {
    event('native-started');
    print "NATIVE_READY pid=$$\r\n", "Native conversation: 日本語 preserved\r\n";
    until (-e $exit_file) { select undef, undef, undef, 0.02; }
    event('native-ended');
    print "NATIVE_ENDED\r\n";
    exit 0;
}
event('acp-started');
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    my $result;
    if ($method eq 'initialize') {
        $result = { protocolVersion => 2, capabilities => { session => { prompt => { image => {} } } }, _meta => { acpAdapter => { tui => 1 } } };
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        if ($method eq 'session/resume') {
            print $json->encode({method => 'session/update', params => {sessionId => 'native-1', update => {sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'native history retained'}}}}), "\n";
            event('acp-resumed');
        }
        print $json->encode({id => $request->{id}, result => {sessionId => 'native-1'}}), "\n";
        print $json->encode({method => 'session/update', params => {sessionId => 'native-1', update => {sessionUpdate => 'state_update', state => 'idle', background => []}}}), "\n";
        next;
    } elsif ($method eq '_acp-adapter/session/tui') {
        event('native-preparing');
        unlink $exit_file;
        $result = { terminal => { sessionId => 'native-1', command => $^X, args => [$0, 'ui', $directory], cwd => getcwd(), env => [] } };
    } elsif ($method eq 'session/prompt') {
        $result = { stopReason => 'end_turn' };
    } else {
        die "unexpected method: $method";
    }
    print $json->encode({id => $request->{id}, result => $result}), "\n";
}
