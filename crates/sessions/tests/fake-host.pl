#!/usr/bin/env perl
# A stand-in for `adroit-next session-host` in the server's tests: it leaves
# the arguments it was given beside its socket, then listens there.
use strict;
use warnings;
use IO::Socket::UNIX;
use JSON::PP;

# Detached as a real host is, it would outlive the test; it ends by itself.
alarm 30;

my ($socket) = map { $ARGV[$_ + 1] } grep { $ARGV[$_] eq '--socket' } 0 .. $#ARGV;
open my $out, '>', "$socket.args" or die "$socket.args: $!";
print $out encode_json([@ARGV]);
close $out;
my $listener = IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $socket, Listen => 8)
    or die "listen on $socket: $!";
# Answers the status request a listing sends, as a host with nothing
# waiting does.
while (my $client = $listener->accept) {
    if (defined(my $line = <$client>)) {
        print $client qq({"op":"status","waiting":false,"last":0}\n);
    }
    close $client;
}
