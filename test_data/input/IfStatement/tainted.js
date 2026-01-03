var c = 2;
var d = 5;

if (taint) {
    var d = 3;
    c = 6;
} else {
    c;
}

c;
d;