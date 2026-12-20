#!/usr/bin/env perl
# Both modes write the same native conversation and refuse a second writer.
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
my $event_file = File::Spec->catfile($directory, 'events');
sub event {
    open my $file, '>>', $event_file or die $!;
    print $file "$_[0]\n";
    close $file;
}

if ($mode eq 'ui') {
    event('account-preserved') if ($ENV{NATIVE_TEST_ACCOUNT} // '') eq 'work account';
    event('native-started');
    $SIG{INT} = sub { event('native-interrupted'); };
    until (-e File::Spec->catfile($directory, 'exit-native')) {
        select undef, undef, undef, 0.02;
    }
    event('native-ended');
    exit 0;
}

event('acp-started');
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    my $result;
    if ($method eq 'initialize') {
        $result = {protocolVersion => 2, _meta => {acpAdapter => {tui => 1}}};
    } elsif ($method eq 'session/new' || $method eq 'session/resume') {
        if ($method eq 'session/resume' && -e File::Spec->catfile($directory, 'exit-native')) {
            print $json->encode({method => 'session/update', params => {sessionId => 'native-1', update => {sessionUpdate => 'agent_message_chunk', content => {type => 'text', text => 'native history retained'}}}}), "\n";
        }
        print $json->encode({id => $request->{id}, result => {sessionId => 'native-1'}}), "\n";
        if (-e File::Spec->catfile($directory, 'hold-initial-idle')) {
            event('acp-opened-before-idle');
            until (-e File::Spec->catfile($directory, 'release-initial-idle')) {
                select undef, undef, undef, 0.02;
            }
        }
        print $json->encode({method => 'session/update', params => {sessionId => 'native-1', update => {sessionUpdate => 'state_update', state => 'idle', background => []}}}), "\n";
        next;
    } elsif ($method eq '_acp-adapter/session/tui') {
        $result = {terminal => {
            sessionId => 'native-1', command => $^X, args => [$0, 'ui', $directory],
            cwd => getcwd(), env => [{name => 'NATIVE_TEST_ACCOUNT', value => 'work account'}]
        }};
    } else {
        die "unexpected method: $method";
    }
    print $json->encode({id => $request->{id}, result => $result}), "\n";
}
