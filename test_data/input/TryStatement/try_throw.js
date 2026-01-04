var c = 3;
var d = 2;

try {
    c = 4;
    throw "error";

    d = 4;
} catch {
    c = 6;
}

c;
d;