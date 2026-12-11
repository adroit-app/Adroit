#!/usr/bin/env perl
# A stand-in for `adroit-next extension nvim`: it answers each `provide`
# with the arguments it was run with and what it was asked.
use strict;
use warnings;
use JSON::PP;

$| = 1;
alarm 30;
my $json = JSON::PP->new->canonical;
while (my $line = <STDIN>) {
    my $msg = $json->decode($line);
    my $method = $msg->{method} // next;
    if ($method eq 'initialize') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {protocol => '0.1.0'}}), "\n";
    } elsif ($method eq 'provide') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => {args => \@ARGV, asked => $msg->{params}{request}}}), "\n";
    } elsif ($method eq 'shutdown') {
        print $json->encode({jsonrpc => '2.0', id => $msg->{id}, result => undef}), "\n";
    } elsif ($method eq 'exit') {
        exit 0;
    }
}
