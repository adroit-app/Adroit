#!/usr/bin/env perl
# Controlled OSC 133 completion markers, independent of a user's shell setup.
use strict;
use warnings;
$| = 1;
alarm 30;
print "\e]133;A\a\e[32mREADY 日本語\e[0m\n\e]133;B\a";
while (my $line = <STDIN>) {
    chomp $line;
    print "\e]133;C\aRECEIVED:$line\n\e]133;D;7\a\e]133;A\a\e]133;B\a";
}
