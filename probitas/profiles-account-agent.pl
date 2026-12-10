#!/usr/bin/env perl
# A synthetic native sign-in CLI; its marker belongs only to this test account.
use strict;
use warnings;
use File::Basename qw(dirname);
use JSON::PP;
$| = 1;
alarm 120;
my $folder = dirname($0);
my $json = JSON::PP->new->canonical;
my $account = $ENV{CLAUDE_CONFIG_DIR} // '';
sub note {
    open my $log, '>>', "$folder/profiles-native.jsonl" or die $!;
    print $log $json->encode($_[0]), "\n";
    close $log;
}
note({args => \@ARGV, home => $ENV{HOME}, account => $account, tty => -t STDIN ? JSON::PP::true : JSON::PP::false});
die 'the account must be an owned absolute directory' unless $account =~ m{^/} && index($account, $folder . '/') == 0;
if (grep { $_ eq 'login' } @ARGV) {
    print "Synthetic sign-in: type OWNED_PROFILE_LOGIN then Enter\n";
    my $line = <STDIN>;
    die 'synthetic login input was not received' unless defined $line && $line =~ /^OWNED_PROFILE_LOGIN\r?\n$/;
    open my $marker, '>', "$account/signed-in.marker" or die $!;
    print $marker "Synthetic owned sign-in only\n";
    close $marker;
    note({loginInputReceived => JSON::PP::true, account => $account});
    print "SYNTHETIC_PROFILE_SIGNED_IN\n";
    exit 0;
}
if (grep { $_ eq 'auth' } @ARGV) {
    if (grep { $_ eq '--fixture-unknown' } @ARGV) { print "{}\n"; exit 0; }
    print $json->encode({loggedIn => -e "$account/signed-in.marker" ? JSON::PP::true : JSON::PP::false, authMethod => 'none', apiProvider => 'firstParty'}), "\n";
    exit 0;
}
die 'the synthetic account CLI must never open a conversation';
