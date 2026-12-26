#!/usr/bin/env perl
# A stand-in for `adroit service`: it adds the arguments it was run with to
# the file named by FAKE_SERVICE_RECORD, answers `status` with
# FAKE_SERVICE_STATUS, and fails anything else, saying why, when
# FAKE_SERVICE_FAILS is set.
use strict;
use warnings;

open my $record, '>>', $ENV{FAKE_SERVICE_RECORD} or die "no record: $!";
print $record join(' ', @ARGV), "\n";
close $record;
if (($ARGV[1] // '') eq 'status') {
    print $ENV{FAKE_SERVICE_STATUS} // '{"written":false,"running":false,"login":false}', "\n";
    exit 0;
}
if ($ENV{FAKE_SERVICE_FAILS}) {
    print STDERR "launchctl refused the service\n";
    exit 3;
}
exit 0;
