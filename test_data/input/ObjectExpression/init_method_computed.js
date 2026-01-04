var key1 = "method1";
var key2 = "method2";

var obj = {
    [key1]() {
        return 100;
    },
    [key2](x) {
        return x * 2;
    }
};

var result1 = obj.method1();
var result2 = obj.method2(25);

result1;
result2;