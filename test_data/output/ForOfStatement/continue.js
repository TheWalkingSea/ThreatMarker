var a = [1, 2, 3];
var b = 0;

{
    {
        1;
        b++;
    }
    {
        2;
        b++;
    }
    {
        3;
    }
}

[1, 2, 3];
2;


var c = 0;

for (var d of tainted) {
    d;
    c++;
}

c;