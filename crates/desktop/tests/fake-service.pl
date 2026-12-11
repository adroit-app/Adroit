#!/usr/bin/env perl
# A stand-in for `adroit-next service enable`: it writes the arguments it was
# run with to the file named by FAKE_SERVICE_RECORD, and fails, saying why,
# when FAKE_SERVICE_FAILS is set.
use strict;
use warnings;

open my $record, '>', $ENV{FAKE_SERVICE_RECORD} or die "no record: $!";
print $record join(' ', @ARGV), "\n";
close $record;
if ($ENV{FAKE_SERVICE_FAILS}) {
    print STDERR "launchctl refused the service\n";
    exit 3;
}
exit 0;
