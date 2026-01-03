var b = 0;
var c = 2;

for (var c of tainted) {
    c;
    b++;
}

b;
c;