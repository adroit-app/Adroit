#!/usr/bin/env perl
# Discovery must never open or prompt a conversation.
use strict;
use warnings;
use JSON::PP;
$| = 1;
alarm 15;
my ($log, $mode) = @ARGV;
my $json = JSON::PP->new->canonical;
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    open my $out, '>>', $log or die "cannot record probe";
    print $out $json->encode($request), "\n";
    close $out;
    my $method = $request->{method} // '';
    my $result;
    if ($method eq 'initialize') {
        $result = {protocolVersion => 2, capabilities => {session => {options => {}}}};
        delete $result->{capabilities}{session}{options} if $mode eq 'unsupported';
    } elsif ($method eq 'session/options') {
        die "PRIVATE_LAUNCH_SECRET\n" if $mode eq 'fail';
        $result = {_meta => {opaque => 'kept'}, configOptions => [{configId => 'native-model', type => 'select', category => 'model', currentValue => 'native-large', options => [{value => 'native-large', name => 'Large'}], _meta => {native => 17}}]};
    } else {
        die "discovery opened a conversation: $method";
    }
    print $json->encode({jsonrpc => '2.0', id => $request->{id}, result => $result}), "\n";
}
