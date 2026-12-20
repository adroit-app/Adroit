#!/usr/bin/env perl
# Native-account stand-in: status never opens a conversation; login owns stdin.
use strict;
use warnings;
use JSON::PP;
$| = 1;
alarm 15;
my $json = JSON::PP->new->canonical;
sub note {
    open my $out, '>>', $ENV{ACCOUNT_FIXTURE_LOG} or die $!;
    print $out $json->encode($_[0]), "\n";
    close $out;
}
note({args => \@ARGV, home => $ENV{HOME}, claude => $ENV{CLAUDE_CONFIG_DIR}, codex => $ENV{CODEX_HOME}, tty => -t STDIN ? JSON::PP::true : JSON::PP::false});
if (grep { $_ eq 'login' } @ARGV) {
    my $line = <STDIN>;
    die 'native login lost terminal input' unless defined $line && $line eq "OWNED_TERMINAL_INPUT\n";
    note({loginInputReceived => JSON::PP::true});
    print "Native login received its terminal input\n";
    exit 23;
}
if (grep { $_ eq 'auth' } @ARGV) {
    print $json->encode({loggedIn => JSON::PP::false}), "\n";
    exit 0;
}
while (my $line = <STDIN>) {
    my $request = $json->decode($line);
    my $method = $request->{method} // '';
    note({method => $method});
    next if $method eq 'initialized';
    my $result;
    if ($method eq 'initialize') { $result = {} }
    elsif ($method eq 'account/read') { $result = {account => undef, requiresOpenaiAuth => JSON::PP::true} }
    else { die "account status opened an unexpected native operation: $method" }
    print $json->encode({id => $request->{id}, result => $result}), "\n";
}
