#!/usr/bin/env perl
# Copies a program into a folder under the name Tauri looks for a bundled
# program by: its name and the target it was built for, `adroit-next-<target>`.
use strict;
use warnings;
use File::Basename qw(basename);
use File::Copy qw(copy);
use File::Path qw(make_path);

my ($program, $folder) = @ARGV;
die "usage: sidecar.pl PROGRAM FOLDER\n" unless defined $folder;
my ($target) = `rustc -vV` =~ /^host: (\S+)/m or die "rustc names no host target\n";
make_path($folder);
my $named = "$folder/" . basename($program) . "-$target";
copy($program, $named) or die "cannot copy $program to $named: $!\n";
chmod 0755, $named;
print "$named\n";
