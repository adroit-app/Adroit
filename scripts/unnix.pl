#!/usr/bin/env perl
# Points the macOS programs named, or those in the folders named, at the
# system's copies of the libraries a nix development shell links them to, so
# the app runs on a Mac without nix, and signs each again, as a changed
# program must be on Apple silicon. A library the system does not carry fails
# here rather than in a user's hands.
use strict;
use warnings;

exit 0 unless $^O eq 'darwin';
my %system = map { $_ => "/usr/lib/$_" } qw(libiconv.2.dylib libz.1.dylib libc++.1.dylib);
my @programs = map { -d $_ ? grep { -f } glob("$_/*") : $_ } @ARGV;
for my $program (@programs) {
    -f $program or die "no program at $program\n";
    my @changes;
    for (`otool -L "$program"`) {
        next unless m{^\s+(/nix/store/\S+/lib/([^/\s]+))};
        my ($from, $name) = ($1, $2);
        my $to = $system{$name} or die "$program links $from, which macOS does not carry\n";
        push @changes, '-change', $from, $to;
    }
    next unless @changes;
    system('install_name_tool', @changes, $program) == 0 or die "install_name_tool failed on $program\n";
    system('codesign', '--force', '--sign', '-', $program) == 0 or die "codesign failed on $program\n";
}
